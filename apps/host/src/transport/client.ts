/** The side of a client, such as `hn`. */
import { readFileSync } from "node:fs";
import type { Socket } from "node:net";
import { LOCAL_VERSION, type LocalEvent, type LocalResponse } from "@hn/spec-schema";
import { validate } from "@hn/validate";
import { parseLine, readLines } from "./lines";
import { checkPrivate, IS_WINDOWS, isPipeName, placesIn, TransportError } from "./places";
import { type LocalCall, type LocalResult, minorFor, type Notice } from "./server";
import { connectTo } from "./socket";

/** One message of hostd: a page of a list. */
const MAX_MESSAGE_BYTES = 16 * 1024 * 1024;
const WELCOME_MS = 5000;
/** After this much, hostd hears that we still read. It must be well below the server's MAX_UNREAD_BYTES. */
const CONFIRM_BYTES = 1024 * 1024;

export interface LocalConnection {
  readonly hostVersion: string;
  /**
   * Resolves with every result, `refused` included. Rejects with a TransportError on a protocol error, on a lost
   * connection, and without sending anything when hostd is too old to know the request.
   */
  request<M extends LocalCall["method"]>(
    method: M,
    params: Extract<LocalCall, { method: M }>["params"],
  ): Promise<LocalResult>;
  readonly closed: Promise<void>;
  close(): void;
}

interface Waiting {
  resolve: (result: LocalResult) => void;
  reject: (error: TransportError) => void;
}

/** The key is read before connecting, so that only the hostd that wrote it can match. */
async function open(dataDir: string): Promise<{ key: string; socket: Socket }> {
  try {
    // Else the key would only prove that whoever listens also wrote the key.
    checkPrivate(dataDir);
    const places = placesIn(dataDir);
    const key = readFileSync(places.key, "utf8");
    const address = IS_WINDOWS ? readFileSync(places.pipe, "utf8") : places.socket;
    if (IS_WINDOWS && !isPipeName(address)) throw new Error("not the name of a pipe of hostd");
    return { key, socket: await connectTo(address) };
  } catch (error) {
    if (error instanceof TransportError) throw error;
    // Any of the files can be missing, or left over from a crash.
    throw new TransportError("transport.not_running", "no hostd answers in this data directory");
  }
}

/** Connects to the hostd of this data directory. Sends nothing but `hello` before hostd has shown its key. */
export async function connectLocal(options: {
  dataDir: string;
  /** An event can come before the caller has seen the result that it follows. */
  onEvent?: (notice: Notice) => void;
}): Promise<LocalConnection> {
  const { key, socket } = await open(options.dataDir);
  const waiting = new Map<number, Waiting>();
  let lastId = 0;
  let isGone = false;
  let isKnown = false;
  let unconfirmed = 0;
  let minor = 0;

  const stop = (error = new TransportError("transport.closed", "hostd closed the connection")) => {
    isGone = true;
    socket.destroy();
    for (const { reject } of waiting.values()) reject(error);
    waiting.clear();
  };
  const closed = new Promise<void>((resolve) => socket.once("close", () => resolve()));
  for (const event of ["end", "close", "error"]) socket.on(event, () => stop());

  const request = (method: string, params: object): Promise<LocalResult> =>
    new Promise((resolve, reject) => {
      if (isGone) {
        reject(new TransportError("transport.closed", "the connection is closed"));
        return;
      }
      const sent = Object.entries(params).filter(([, value]) => value !== undefined);
      const names = [method, ...sent.map(([key]) => `${method}.${key}`)];
      if (names.some((name) => minorFor(name) > minor)) {
        const detail = "the running hostd is older than hn and cannot do this; restart hostd";
        reject(new TransportError("transport.old_host", detail));
        return;
      }
      const id = ++lastId;
      waiting.set(id, { resolve, reject });
      socket.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });

  /** hostd cannot see on Windows whether we read, and drops who is silent for too long. */
  const confirm = (bytes: number) => {
    unconfirmed += bytes;
    if (!isKnown || unconfirmed < CONFIRM_BYTES) return;
    unconfirmed = 0;
    // Only the message counts. When the connection is lost, `closed` says so.
    request("status", {}).catch(() => {});
  };

  const receive = (line: Buffer): boolean => {
    confirm(line.length);
    const frame = parseLine(line);
    // Nobody hears an event of a program that has not shown the key.
    if (isKnown && validate("local-event", frame).ok) {
      const { jsonrpc: _, ...notice } = frame as LocalEvent;
      options.onEvent?.(notice as Notice);
      return !isGone;
    }
    const isResult = validate("local-response", frame).ok;
    const isError = validate("ipc-error", frame).ok;
    const { id } = (isResult || isError ? frame : { id: null }) as { id: number | null };
    const asked = id === null ? undefined : waiting.get(id);
    const refused = new TransportError("transport.refused", "hostd answered with a protocol error");
    if (id === null || !asked) {
      stop(refused);
      return false;
    }
    waiting.delete(id);
    if (isResult) asked.resolve((frame as LocalResponse).result);
    else asked.reject(refused);
    return !isGone;
  };
  readLines(socket, MAX_MESSAGE_BYTES, receive, () => stop());

  const timer = setTimeout(() => stop(), WELCOME_MS);
  try {
    const hello = await request("hello", { version: LOCAL_VERSION });
    if (hello.status === "unsupported_version") {
      const detail = "hn and hostd are of different versions; restart hostd";
      throw new TransportError("transport.unsupported_version", detail);
    }
    if (hello.status !== "welcome" || hello.key !== key) {
      throw new TransportError(
        "transport.wrong_key",
        "this is not the hostd of the data directory",
      );
    }
    minor = Math.min(hello.version.minor, LOCAL_VERSION.minor);
    isKnown = true;
    return { hostVersion: hello.host_version, request, closed, close: () => stop() };
  } catch (error) {
    stop();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
