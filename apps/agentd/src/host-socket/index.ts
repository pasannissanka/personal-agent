/**
 * agentd module `host-socket`. Owning workstream: WS04. Constraints: C-01, C-03, C-09, C-10, C-26.
 * The one way in and out of agentd: newline-delimited JSON-RPC frames on the socket that the launcher made.
 * Architecture: docs/architecture/02-harness.md.
 */
import { createReadStream, createWriteStream, fstatSync } from "node:fs";
import { Socket } from "node:net";
import { Duplex } from "node:stream";
import {
  HOST_TO_AGENT_METHODS,
  type IpcAgentEvent,
  type IpcAgentRequest,
  type IpcError,
  type IpcHostEvent,
  type IpcHostRequest,
  type IpcResponse,
} from "@hn/spec-schema";
import { validate } from "@hn/validate";
import { HostSocketError, type HostSocketErrorCode } from "./errors";
import { FrameReader } from "./frames";
import { ModelCalls } from "./model-calls";

/** The largest frame that the specs allow: a run state of 4 Mi characters, each escaped to 6 bytes, and the rest. */
export const MAX_FRAME_BYTES = 32 * 1024 * 1024;

export { HostSocketError, type HostSocketErrorCode };

/** Both must be synchronous: a rejected promise would escape the connection. */
export interface HostHandlers {
  /**
   * Called before the request is acknowledged; returning acknowledges it. A HostSocketError `host.unknown_method` is answered with -32601 and
   * IPC_UNKNOWN_METHOD, and anything else that is thrown with -32603 and IPC_INTERNAL, never with its text.
   */
  request(frame: IpcHostRequest): void;
  /** Every event but the pieces of a model answer, which go to the body that `modelFetch` gave. */
  event(frame: Exclude<IpcHostEvent, { method: "model.chunk" }>): void;
}

export type HostResult = IpcResponse["result"];
type Params<F, M> = F extends { method: M; params: infer P } ? P : never;

interface OpenCall {
  method: IpcAgentRequest["method"];
  resolve: (result: HostResult) => void;
  reject: (error: HostSocketError) => void;
}

const UNKNOWN_METHOD = {
  code: -32601,
  message: "Method not found",
  hn_code: "IPC_UNKNOWN_METHOD",
};
const INVALID_PARAMS = { code: -32602, message: "Invalid params", hn_code: "IPC_INVALID_PARAMS" };
const INTERNAL = { code: -32603, message: "Internal error", hn_code: "IPC_INTERNAL" };

const badFrame = () => new HostSocketError("host.bad_frame");

/**
 * The rule of the cassettes (c09 in spec-schema): a tool call has a result, a model call is answered, and the rest are
 * acknowledged. Each can be denied.
 */
function fits(method: IpcAgentRequest["method"], status: HostResult["status"]): boolean {
  if (status === "denied") return true;
  if (method === "model.call") return status === "answered";
  // hostd refuses an answer that does not match the run's `output_schema`.
  if (method === "run.finish" && status === "failed") return true;
  return method === "tool.call" ? status !== "ack" && status !== "answered" : status === "ack";
}

/** The frame, checked against its spec. */
function parse<T>(spec: string, frame: unknown): T {
  const result = validate(spec, frame);
  if (!result.ok) throw badFrame();
  return result.value as T;
}

/**
 * Frames over one socket. The host is trusted, but a frame that breaks the contract means that the two sides no longer
 * agree, so it ends the connection. Two cases are answered instead, because the sender can tell which request failed:
 * a request with a method that the host may not send (-32601, IPC_UNKNOWN_METHOD), and one with wrong parameters
 * (-32602, IPC_INVALID_PARAMS).
 */
export class HostConnection {
  /** Why the connection ended. Never rejects. */
  readonly closed: Promise<HostSocketErrorCode>;
  /** The `fetch` for `@hn/llm`: each call is one `model.call` to the host, and nothing else can be reached (C-03). */
  readonly modelFetch = (input: string | URL | Request, init?: RequestInit): Promise<Response> =>
    this.#models.fetch(input, init);
  readonly #models = new ModelCalls(this);
  readonly #stream: Duplex;
  readonly #handlers: HostHandlers;
  readonly #calls = new Map<number, OpenCall>();
  #nextId = 1;
  #ended = false;
  #resolveClosed: (code: HostSocketErrorCode) => void = () => {};

  constructor(stream: Duplex, handlers: HostHandlers, maxFrameBytes = MAX_FRAME_BYTES) {
    this.#stream = stream;
    this.#handlers = handlers;
    this.closed = new Promise((resolve) => {
      this.#resolveClosed = resolve;
    });
    const reader = new FrameReader(maxFrameBytes);
    stream.on("data", (chunk: Uint8Array) => {
      try {
        for (const frame of reader.read(chunk)) {
          if (this.#ended) return;
          this.#receive(frame);
        }
      } catch (error) {
        this.#end(error instanceof HostSocketError ? error.code : "host.bad_frame");
      }
    });
    // The listener for "error" stays on: without one, a late error would end the process.
    for (const event of ["end", "close", "error"]) stream.on(event, () => this.#end("host.closed"));
  }

  /** Sends a request and gives the host's result, whose status fits the method. Rejects with a HostSocketError. */
  call<M extends IpcAgentRequest["method"]>(
    method: M,
    params: Params<IpcAgentRequest, M>,
  ): Promise<HostResult> {
    return new Promise((resolve, reject) => {
      if (this.#ended) return reject(new HostSocketError("host.closed"));
      const id = this.#nextId++;
      // Before sending: an in-memory stream can bring the answer at once.
      this.#calls.set(id, { method, resolve, reject });
      this.#send({ id, method, params });
    });
  }

  notify<M extends IpcAgentEvent["method"]>(method: M, params: Params<IpcAgentEvent, M>): void {
    this.#send({ method, params });
  }

  close(): void {
    this.#end("host.closed");
  }

  #send(frame: object): void {
    if (!this.#ended) this.#stream.write(`${JSON.stringify({ jsonrpc: "2.0", ...frame })}\n`);
  }

  #receive(frame: unknown): void {
    if (typeof frame !== "object" || frame === null || Array.isArray(frame)) throw badFrame();
    if (!("method" in frame)) this.#answer(frame);
    else if ("id" in frame) this.#request(frame as { id: unknown; method: unknown });
    else this.#event(parse<IpcHostEvent>("ipc-host-event", frame));
  }

  #event(event: IpcHostEvent): void {
    try {
      if (event.method === "model.chunk") this.#models.chunk(event.params);
      else this.#handlers.event(event);
    } catch {
      throw new HostSocketError("host.handler_failed");
    }
  }

  #request(frame: { id: unknown; method: unknown }): void {
    const { id, method } = frame;
    if (!Number.isSafeInteger(id) || (id as number) < 0) throw badFrame();
    if (!HOST_TO_AGENT_METHODS.includes(method as string)) {
      this.#send({ id, error: UNKNOWN_METHOD });
      return;
    }
    const request = validate("ipc-host-request", frame);
    if (!request.ok) {
      this.#send({ id, error: INVALID_PARAMS });
      return;
    }
    try {
      this.#handlers.request(request.value as IpcHostRequest);
    } catch (error) {
      const unknown = error instanceof HostSocketError && error.code === "host.unknown_method";
      this.#send({ id, error: unknown ? UNKNOWN_METHOD : INTERNAL });
      return;
    }
    this.#send({ id, result: { status: "ack" } });
  }

  #answer(frame: object): void {
    const failed = "error" in frame;
    const answer = failed
      ? parse<IpcError>("ipc-error", frame)
      : parse<IpcResponse>("ipc-response", frame);
    const call = answer.id === null ? undefined : this.#calls.get(answer.id);
    if (!call || answer.id === null) throw badFrame();
    const status = "result" in answer ? answer.result.status : undefined;
    if (status && !fits(call.method, status)) throw badFrame();
    this.#calls.delete(answer.id);
    if ("result" in answer) call.resolve(answer.result);
    else call.reject(new HostSocketError("host.protocol_error"));
  }

  #end(code: HostSocketErrorCode): void {
    if (this.#ended) return;
    this.#ended = true;
    this.#stream.destroy();
    for (const call of this.#calls.values()) call.reject(new HostSocketError("host.closed"));
    this.#calls.clear();
    this.#resolveClosed(code);
  }
}

/**
 * The launcher's socket: always descriptor 4 (crates/hn-jail/README.md). On Windows it is a pipe that goes both ways.
 * Throws `host.closed` if it is neither.
 */
export function openHostSocket(): Duplex {
  try {
    const found = fstatSync(4);
    if (process.platform === "win32" && found.isFIFO()) {
      // Bun cannot open it as a Socket.
      const readable = createReadStream("", { fd: 4, autoClose: false });
      const writable = createWriteStream("", { fd: 4, autoClose: false });
      return Duplex.from({ readable, writable });
    }
    if (found.isSocket()) return new Socket({ fd: 4, readable: true, writable: true });
  } catch {
    // Not open. Handled below.
  }
  throw new HostSocketError("host.closed");
}
