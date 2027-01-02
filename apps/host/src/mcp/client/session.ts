/**
 * One conversation with an MCP server: JSON-RPC over a jailed child's stdio (C-06), or over HTTP through the egress
 * gateway (C-03). It knows no other way out. What a server says is untrusted: a wrong answer ends as an McpError.
 */
import type { Egress } from "../../egress/index";
import { LaunchError, type LaunchedServer } from "../../launcher/index";

export type McpErrorCode =
  | "mcp.invalid_connector"
  /** Nothing was asked of the server. */
  | "mcp.unavailable"
  | "mcp.timeout"
  | "mcp.bad_answer"
  /** The server has forgotten the session, and did not do what was asked. */
  | "mcp.no_session"
  | "mcp.secret_in_answer"
  /** Not the form that the approved fields say, so nothing of it goes on. */
  | "mcp.other_form"
  /** An approved tool is no longer what the user approved (C-16). */
  | "mcp.tools_changed"
  /** The files of a local server are not the approved ones, so it does not start (C-16). */
  | "mcp.files_changed";

/** Messages never hold anything that a server said, or an address (C-21, C-26). */
export class McpError extends Error {
  override readonly name = "McpError";
  readonly code: McpErrorCode;

  constructor(code: McpErrorCode, detail: string) {
    super(`${code}: ${detail}`);
    this.code = code;
  }
}

type Json = Record<string, unknown>;
export type Reply = { result: Json } | { error: Json };

export interface Session {
  /** Whether it is over, so that the next call needs a new one. */
  readonly hasEnded: boolean;
  /** Whether the server has said that its list of tools changed. Whoever reads the list sets it back before. */
  hasNewTools: boolean;
  request(method: string, params: Json, runId: string): Promise<Reply>;
  notify(method: string, runId: string): Promise<void>;
  close(): Promise<void>;
}

/** What a server may send for one request, in bytes. Reading and searching more would hold up hostd. */
export const MAX_ANSWER_BYTES = 1024 * 1024;
/** Handling a line takes time however short it is. This allows about 8000 of them for one request. */
const LINE_COST = 128;
/** What may wait for a server that does not read, in bytes. It is hostd's memory, not the jail's. */
export const MAX_QUEUED_BYTES = 4 * 1024 * 1024;
/** Newest first. Tool calls look the same in all of them. */
const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

export const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The messages in one text. A server may send several at once. Anything else is left out. */
function messagesIn(text: string): Json[] {
  if (text.trim() === "") return [];
  try {
    const value: unknown = JSON.parse(text);
    return (Array.isArray(value) ? value : [value]).filter(isObject);
  } catch {
    return [];
  }
}

/** Bytes in one buffer that doubles, so that many small pieces take no more room than one large one. */
class Bytes {
  #buffer = Buffer.alloc(0);
  #length = 0;

  add(piece: Uint8Array): void {
    const length = this.#length + piece.length;
    if (length > this.#buffer.length) {
      const larger = Buffer.alloc(Math.max(length, this.#buffer.length * 2));
      this.#buffer.copy(larger, 0, 0, this.#length);
      this.#buffer = larger;
    }
    this.#buffer.set(piece, this.#length);
    this.#length = length;
  }

  /** What was added since the last time. */
  take(): string {
    const text = this.#buffer.toString("utf8", 0, this.#length);
    this.#length = 0;
    return text;
  }
}

/** Cuts what a server sends into lines, up to a limit. Each byte is looked at once. */
class Lines {
  /** How much more it may send, in bytes. A line costs LINE_COST more. */
  left: number;
  readonly #rest = new Bytes();

  constructor(left: number) {
    this.left = left;
  }

  /** Undefined once the server has sent too much. */
  take(chunk: Uint8Array): string[] | undefined {
    this.left -= chunk.length;
    const lines: string[] = [];
    let from = 0;
    for (let to = chunk.indexOf(10); to >= 0; to = chunk.indexOf(10, from)) {
      this.left -= LINE_COST;
      if (this.left < 0) return undefined;
      this.#rest.add(chunk.subarray(from, to));
      lines.push(this.#rest.take());
      from = to + 1;
    }
    if (this.left < 0) return undefined;
    this.#rest.add(chunk.subarray(from));
    return lines;
  }
}

function replyTo(id: number, message: Json): Reply | undefined {
  if (message.id !== id || message.method !== undefined) return undefined;
  if (isObject(message.error)) return { error: message.error };
  return isObject(message.result) ? { result: message.result } : undefined;
}

/** It offers the server nothing: no files, no model and no questions to the user. */
export async function handshake(session: Session, runId: string): Promise<void> {
  const params = {
    protocolVersion: VERSIONS[0],
    capabilities: {},
    clientInfo: { name: "home-node", version: "0.0.0" },
  };
  const reply = await session.request("initialize", params, runId);
  const version = "result" in reply ? reply.result.protocolVersion : undefined;
  if (typeof version !== "string" || !VERSIONS.includes(version))
    throw new McpError("mcp.bad_answer", "the server speaks no version that the host knows");
  await session.notify("notifications/initialized", runId);
}

const saysNewTools = ({ method }: Json): boolean => method === "notifications/tools/list_changed";

/** One JSON message per line. */
export class StdioSession implements Session {
  hasNewTools = false;
  readonly #server: LaunchedServer;
  readonly #onFault: (error: unknown) => void;
  readonly #open = new Map<number, (reply: Reply) => void>();
  #lastId = 0;
  /** It shares hostd's one thread with everything else, so each request lets it send a limited amount. */
  readonly #lines = new Lines(MAX_ANSWER_BYTES);
  /** Written, but not yet read by the server, in bytes. */
  #queued = 0;
  #hasEnded = false;
  #isRetired = false;
  #onIdle: (() => void) | undefined;

  /** `onFault` hears when a server that sends or leaves too much cannot be stopped. */
  constructor(server: LaunchedServer, onFault: (error: unknown) => void) {
    this.#server = server;
    this.#onFault = onFault;
    server.stdout.on("data", (chunk: Buffer) => this.#take(chunk));
    const end = () => {
      this.#hasEnded = true;
    };
    server.exited.then(end, end);
  }

  get hasEnded(): boolean {
    return this.#hasEnded || this.#isRetired;
  }

  /** Takes no new calls and stops the server after the open ones. */
  async retire(): Promise<void> {
    this.#isRetired = true;
    if (this.#open.size > 0) {
      await new Promise<void>((resolve) => {
        this.#onIdle = resolve;
      });
    }
    await this.close();
  }

  async request(method: string, params: Json): Promise<Reply> {
    if (this.#hasEnded) throw new McpError("mcp.unavailable", "the server is gone");
    this.#lastId += 1;
    const id = this.#lastId;
    let isSent = false;
    try {
      return await this.#server.call(
        () =>
          new Promise<Reply>((resolve) => {
            this.#open.set(id, resolve);
            this.#lines.left += MAX_ANSWER_BYTES;
            this.#send({ id, method, params });
            isSent = true;
          }),
      );
    } catch (error) {
      if (!(error instanceof LaunchError)) throw error;
      if (error.code === "launcher.kill_failed") throw error;
      // Whatever the launcher found wrong, it has killed the server.
      this.#hasEnded = true;
      if (!isSent) throw new McpError("mcp.unavailable", "the server is gone");
      if (error.code === "launcher.call_timeout")
        throw new McpError("mcp.timeout", "the server did not answer in time");
      throw new McpError("mcp.bad_answer", "the server ended during the call");
    } finally {
      this.#open.delete(id);
      this.#lines.left = Math.min(this.#lines.left, (this.#open.size + 1) * MAX_ANSWER_BYTES);
      if (this.#open.size === 0) this.#onIdle?.();
    }
  }

  async notify(method: string): Promise<void> {
    this.#send({ method });
  }

  async close(): Promise<void> {
    this.#hasEnded = true;
    await this.#server.stop();
  }

  #send(message: Json): void {
    if (this.#hasEnded) return;
    const line = Buffer.from(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
    // Bun does not count what waits for a real process in `writableLength`.
    this.#queued += line.length;
    this.#server.stdin.write(line, () => {
      this.#queued -= line.length;
    });
    if (this.#queued > MAX_QUEUED_BYTES) this.#giveUp();
  }

  #take(chunk: Buffer): void {
    if (this.#hasEnded) return;
    const lines = this.#lines.take(chunk);
    if (!lines) this.#giveUp();
    for (const line of lines ?? []) {
      const messages = messagesIn(line);
      // A line can hold many, and each may get an answer.
      this.#lines.left -= messages.length * LINE_COST;
      if (this.#lines.left < 0) {
        this.#giveUp();
        return;
      }
      for (const message of messages) this.#hear(message);
    }
  }

  /** The launcher rejects the open calls once the server is gone. */
  #giveUp(): void {
    this.close().catch(this.#onFault);
  }

  #hear(message: Json): void {
    const { id, method } = message;
    if (saysNewTools(message)) this.hasNewTools = true;
    if (typeof id !== "number" && typeof id !== "string") return;
    if (method === "ping") this.#send({ id, result: {} });
    else if (method !== undefined)
      this.#send({ id, error: { code: -32601, message: "Method not found" } });
    else if (typeof id === "number") {
      const reply = replyTo(id, message);
      if (reply) this.#open.get(id)?.(reply);
    }
  }
}

/** Streamable HTTP: every message is a POST, answered with JSON or an event stream. */
export class HttpSession implements Session {
  hasNewTools = false;
  readonly #url: string;
  readonly #mcp: Egress["mcp"];
  readonly #timeoutMs: number;
  /** What the server gave to go with every later message. */
  readonly #headers: Record<string, string> = {};
  #lastId = 0;
  #hasEnded = false;

  constructor(serverId: string, mcp: Egress["mcp"], timeoutMs: number) {
    // Not a real host: the gateway knows the server's address by this id.
    this.#url = `http://hn-host/mcp/${serverId}`;
    this.#mcp = mcp;
    this.#timeoutMs = timeoutMs;
  }

  get hasEnded(): boolean {
    return this.#hasEnded;
  }

  async request(method: string, params: Json, runId: string): Promise<Reply> {
    this.#lastId += 1;
    const id = this.#lastId;
    const reply = await this.#post({ id, method, params }, runId, (chunks, isStream) =>
      readReply(chunks, isStream, id, (message) => {
        if (saysNewTools(message)) this.hasNewTools = true;
      }),
    );
    if (method === "initialize" && "result" in reply)
      this.#headers["mcp-protocol-version"] = String(reply.result.protocolVersion);
    return reply;
  }

  async notify(method: string, runId: string): Promise<void> {
    await this.#post({ method }, runId, async () => {});
  }

  /** The server lets go of a session by itself. */
  async close(): Promise<void> {
    this.#hasEnded = true;
  }

  async #post<T>(message: Json, runId: string, read: Read<T>) {
    const signal = AbortSignal.timeout(this.#timeoutMs);
    const request = new Request(this.#url, {
      method: "POST",
      headers: {
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
        ...this.#headers,
      },
      body: JSON.stringify({ jsonrpc: "2.0", ...message }),
      signal,
    });
    try {
      const response = await this.#mcp(request, runId);
      if (response.status === 404 && this.#headers["mcp-session-id"] !== undefined) {
        this.#hasEnded = true;
        throw new McpError("mcp.no_session", "the server has forgotten the session");
      }
      if (!response.ok) throw new McpError("mcp.bad_answer", `status ${response.status}`);
      const sessionId = response.headers.get("mcp-session-id");
      if (sessionId !== null && message.method === "initialize")
        this.#headers["mcp-session-id"] = sessionId;
      const reader = response.body?.getReader();
      // The time counts until the last byte. This ends a read that waits.
      const stop = () => void reader?.cancel().catch(() => {});
      signal.addEventListener("abort", stop);
      try {
        const isStream = /^text\/event-stream\b/i.test(response.headers.get("content-type") ?? "");
        return await read(chunksOf(reader), isStream);
      } finally {
        signal.removeEventListener("abort", stop);
        stop();
      }
    } catch (error) {
      if (signal.aborted) throw new McpError("mcp.timeout", "the server did not answer in time");
      if (error instanceof McpError) throw error;
      throw new McpError("mcp.bad_answer", "the answer broke off");
    }
  }
}

const tooLarge = () => new McpError("mcp.bad_answer", "the answer is too large");

type Read<T> = (chunks: AsyncIterable<Uint8Array>, isStream: boolean) => Promise<T>;

async function* chunksOf(reader: { read(): Promise<{ value?: Uint8Array }> } | undefined) {
  for (let next = await reader?.read(); next?.value; next = await reader?.read()) yield next.value;
}

async function readReply(
  chunks: AsyncIterable<Uint8Array>,
  isStream: boolean,
  id: number,
  hear: (message: Json) => void,
): Promise<Reply> {
  const find = (text: string) => {
    const messages = messagesIn(text);
    messages.forEach(hear);
    return messages.map((message) => replyTo(id, message)).find((reply) => reply !== undefined);
  };
  const lines = new Lines(MAX_ANSWER_BYTES);
  const whole = new Bytes();
  let data: string[] = [];
  let size = 0;
  for await (const chunk of chunks) {
    if (!isStream) {
      size += chunk.length;
      if (size > MAX_ANSWER_BYTES) throw tooLarge();
      whole.add(chunk);
      continue;
    }
    const found = lines.take(chunk);
    if (!found) throw tooLarge();
    // An event is lines up to an empty one. What it says is in those that start with `data:`.
    for (const line of found) {
      if (line.startsWith("data:")) data.push(line.slice(5));
      if (line.trimEnd() !== "") continue;
      const reply = find(data.join("\n"));
      if (reply) return reply;
      data = [];
    }
  }
  const reply = isStream ? undefined : find(whole.take());
  if (!reply) throw new McpError("mcp.bad_answer", "there is no reply in the answer");
  return reply;
}
