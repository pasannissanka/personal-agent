/** The side of hostd: who connects, what they may send, and what they get (ADR-0046). */
import { randomBytes } from "node:crypto";
import { chmodSync, rmSync } from "node:fs";
import type { Socket } from "node:net";
import type { LogCode, Logger } from "@hn/log";
import {
  LOCAL_SINCE,
  LOCAL_VERSION,
  type LocalEvent,
  type LocalRequest,
  type LocalResponse,
} from "@hn/spec-schema";
import { validate } from "@hn/validate";
import { parseLine, readLines } from "./lines";
import { IS_WINDOWS, newPipeName, preparePlaces, writePrivate } from "./places";
import { listenAt } from "./socket";

/** One message of a client. */
const MAX_MESSAGE_BYTES = 1024 * 1024;
/** What waits for a client that does not read. */
const MAX_UNREAD_BYTES = 4 * 1024 * 1024;
const MAX_CLIENTS = 32;
const MAX_OPEN_REQUESTS = 16;
/** On Windows another user can open the pipe for reading, and would keep a place forever. */
const HELLO_MS = 5000;
/** How long a client may take to read the last messages. */
const DRAIN_MS = 1000;

/** Fixed texts: nothing from a message goes back in an error (C-26). */
const ERRORS = {
  IPC_PARSE_ERROR: [-32700, "Parse error"],
  IPC_INVALID_REQUEST: [-32600, "Invalid request"],
  IPC_INTERNAL: [-32603, "Internal error"],
  IPC_BUSY: [-32000, "Too many open requests"],
} as const;

export type LocalResult = LocalResponse["result"];
/** Every request but `hello`, which the endpoint answers itself. */
export type LocalCall = Exclude<LocalRequest, { method: "hello" }>;
export type Notice = LocalEvent extends infer E
  ? E extends unknown
    ? Omit<E, "jsonrpc">
    : never
  : never;

/** The minor version of the contract that a request, an event or a field needs, by its name in `LOCAL_SINCE`. */
export const minorFor = (name: string): number =>
  Object.hasOwn(LOCAL_SINCE, name) ? LOCAL_SINCE[name as keyof typeof LOCAL_SINCE] : 0;

/** `part` without the fields that came after this minor version. */
const known = (part: object, name: string, minor: number) =>
  Object.fromEntries(Object.entries(part).filter(([key]) => minorFor(`${name}.${key}`) <= minor));

/** An older client would refuse the whole answer for a field that it does not know. */
function knownResult(full: LocalResult, minor: number) {
  const result = known(full, full.status, minor);
  if (!("items" in full)) return result;
  const items = full.items.map((item) => known(item, `${full.status}.items`, minor));
  return { ...result, items };
}

/** One connected client. */
export interface LocalPeer {
  /** Does nothing when the client is gone, or too old to know such an event. */
  send(notice: Notice): void;
  /** Whether the client's version of the contract has this event. */
  knows(method: Notice["method"]): boolean;
}

export interface Reply {
  result: LocalResult;
  /** Called once the result is on its way, so that events about it come after it. */
  after?: () => void;
}

/** A rejection becomes an internal error for the client, which keeps its connection. */
export type LocalHandler = (call: LocalCall, peer: LocalPeer) => Promise<Reply>;

export interface LocalOptions {
  /** The caller holds its lock, so a socket that is there already is a leftover. */
  dataDir: string;
  hostVersion: string;
  log: Logger;
  handle: LocalHandler;
}

export interface LocalEndpoint {
  /** Takes no new clients and removes the endpoint. Call it before the lock is given up. */
  stopListening(): void;
  /** Also ends the connections, after what is still on its way to clients that read. */
  close(): Promise<void>;
}

class Client implements LocalPeer {
  readonly #options: LocalOptions;
  readonly #key: string;
  readonly #socket: Socket;
  readonly #hello: ReturnType<typeof setTimeout>;
  /** Resolves when the connection is gone. */
  readonly gone: Promise<void>;
  /** The ids of the requests that have no answer yet. */
  readonly #open = new Set<number>();
  /** What was sent since the client last said something. */
  #unconfirmed = 0;
  #state: "new" | "greeted" | "closed" = "new";
  /** The lower of the two minor versions. */
  #minor = 0;

  constructor(options: LocalOptions, key: string, socket: Socket) {
    this.#options = options;
    this.#key = key;
    this.#socket = socket;
    this.#hello = setTimeout(() => this.#drop("local.no_hello"), HELLO_MS);
    this.gone = new Promise((resolve) => socket.once("close", () => resolve()));
    const stop = () => this.#stop();
    // It can still wait for answers without reading them, so it gets no more time than any other.
    socket.on("end", () => this.finish());
    socket.on("close", stop);
    socket.on("error", stop);
    readLines(
      socket,
      MAX_MESSAGE_BYTES,
      (line) => {
        this.#receive(line);
        return this.#state !== "closed";
      },
      () => this.#break("IPC_INVALID_REQUEST", "local.too_large"),
    );
  }

  send(notice: Notice): void {
    if (this.#state !== "greeted" || !this.knows(notice.method)) return;
    const frame = { jsonrpc: "2.0", ...notice };
    // Without the event the client would wait for ever.
    if (validate("local-event", frame).ok) this.#write(frame);
    else this.#drop("local.invalid_event");
  }

  knows(method: Notice["method"]): boolean {
    return minorFor(method) <= this.#minor;
  }

  /** Ends the connection once the client has read everything, or DRAIN_MS later. */
  finish(): void {
    if (this.#state === "closed") return;
    this.#stop();
    this.#socket.end();
    const timer = setTimeout(() => this.#socket.destroy(), DRAIN_MS);
    this.#socket.once("close", () => clearTimeout(timer));
  }

  #stop(): void {
    clearTimeout(this.#hello);
    this.#state = "closed";
  }

  #drop(error_code: LogCode): void {
    if (this.#state === "closed") return;
    this.#stop();
    this.#options.log.warn("local.client_dropped", { error_code });
    this.#socket.destroy();
  }

  /** The client broke the protocol. It hears why, unless it has not said a valid `hello`. */
  #break(hn_code: keyof typeof ERRORS, error_code: LogCode, id: number | null = null): void {
    if (this.#state !== "greeted") {
      this.#drop(error_code);
      return;
    }
    this.#options.log.warn("local.client_dropped", { error_code });
    this.#sendError(id, hn_code);
    this.finish();
  }

  #write(frame: object): void {
    if (this.#state === "closed") return;
    const text = `${JSON.stringify(frame)}\n`;
    this.#socket.write(text);
    this.#unconfirmed += Buffer.byteLength(text);
    // On a Windows pipe Bun keeps all that is unread and reports it as sent, so only the client can
    // tell that it still reads. `connectLocal` does so with a `status` for each MiB.
    const unread = IS_WINDOWS ? this.#unconfirmed : this.#socket.writableLength;
    if (unread > MAX_UNREAD_BYTES) this.#drop("local.too_slow");
  }

  #sendError(id: number | null, hn_code: keyof typeof ERRORS): void {
    const [code, message] = ERRORS[hn_code];
    this.#write({ jsonrpc: "2.0", id, error: { code, message, hn_code } });
  }

  #receive(line: Buffer): void {
    if (this.#state === "closed") return;
    this.#unconfirmed = 0;
    const frame = parseLine(line);
    if (frame === undefined) {
      this.#break("IPC_PARSE_ERROR", "local.not_json");
      return;
    }
    const checked = validate("local-request", frame);
    if (!checked.ok) {
      this.#break("IPC_INVALID_REQUEST", "local.invalid_request");
      return;
    }
    const request = checked.value as LocalRequest;
    if (this.#state === "new") this.#greet(request);
    else if (request.method === "hello" || this.#open.has(request.id)) {
      // Not with the id: the client would take the error for the answer that it still waits for.
      this.#break("IPC_INVALID_REQUEST", "local.invalid_request");
    } else if (this.#open.size >= MAX_OPEN_REQUESTS) this.#sendError(request.id, "IPC_BUSY");
    else void this.#answer(request);
  }

  #greet(request: LocalRequest): void {
    if (request.method !== "hello") {
      this.#drop("local.no_hello");
      return;
    }
    clearTimeout(this.#hello);
    this.#state = "greeted";
    const answer = (result: LocalResult) => this.#write({ jsonrpc: "2.0", id: request.id, result });
    if (request.params.version.major !== LOCAL_VERSION.major) {
      answer({ status: "unsupported_version", version: LOCAL_VERSION });
      this.finish();
      return;
    }
    this.#minor = Math.min(request.params.version.minor, LOCAL_VERSION.minor);
    const { hostVersion: host_version } = this.#options;
    answer({ status: "welcome", version: LOCAL_VERSION, host_version, key: this.#key });
  }

  async #answer(call: LocalCall): Promise<void> {
    const { id } = call;
    this.#open.add(id);
    try {
      const { result: full, after } = await this.#options.handle(call, this);
      const frame = { jsonrpc: "2.0", id, result: knownResult(full, this.#minor) };
      const isValid = validate("local-response", frame).ok;
      this.#open.delete(id);
      if (isValid) this.#write(frame);
      else {
        this.#options.log.error("local.invalid_answer");
        this.#sendError(id, "IPC_INTERNAL");
      }
      after?.();
    } catch {
      // The error can hold content, and one with a code was for the handler to answer (C-26).
      this.#options.log.error("local.handler_failed");
      if (this.#open.delete(id)) this.#sendError(id, "IPC_INTERNAL");
    }
  }
}

/** Starts to serve. Throws a TransportError when the data directory is no safe place for it. */
export async function listenLocal(options: LocalOptions): Promise<LocalEndpoint> {
  const places = preparePlaces(options.dataDir);
  const key = randomBytes(32).toString("base64url");
  const clients = new Set<Client>();
  const remove = () => {
    for (const path of [places.key, places.pipe, places.socket]) rmSync(path, { force: true });
  };
  remove();
  const address = IS_WINDOWS ? newPipeName() : places.socket;
  const server = await listenAt(address, (socket) => {
    if (clients.size >= MAX_CLIENTS) {
      socket.on("error", () => {});
      socket.destroy();
      options.log.warn("local.client_dropped", { error_code: "local.too_many" });
      return;
    }
    const client = new Client(options, key, socket);
    clients.add(client);
    void client.gone.then(() => clients.delete(client));
  });
  let isListening = true;
  const stopListening = () => {
    if (!isListening) return;
    isListening = false;
    server.close();
    remove();
  };
  server.on("error", () => options.log.error("local.endpoint_failed"));
  try {
    if (!IS_WINDOWS) chmodSync(address, 0o600);
    writePrivate(places.key, key);
    if (IS_WINDOWS) writePrivate(places.pipe, address);
  } catch (error) {
    stopListening();
    throw error;
  }
  options.log.info("local.listening");
  return {
    stopListening,
    async close() {
      stopListening();
      // What has just happened is still on its way to the clients.
      await new Promise((resolve) => setImmediate(resolve));
      for (const client of clients) client.finish();
      await Promise.all([...clients].map(({ gone }) => gone));
    },
  };
}
