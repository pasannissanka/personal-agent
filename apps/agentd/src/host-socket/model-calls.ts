import { randomBytes } from "node:crypto";
import type { IpcAgentEvent, IpcAgentRequest, IpcHostEvent, IpcResponse } from "@hn/spec-schema";
import { HostSocketError } from "./errors";

type ModelCall = Extract<IpcAgentRequest, { method: "model.call" }>["params"];
type ModelCancel = Extract<IpcAgentEvent, { method: "model.cancel" }>["params"];
type ModelChunk = Extract<IpcHostEvent, { method: "model.chunk" }>["params"];

interface Host {
  call(method: "model.call", params: ModelCall): Promise<IpcResponse["result"]>;
  notify(method: "model.cancel", params: ModelCancel): void;
}

/** The one URL that `@hn/llm` calls. `hn-host` is not a real host: every call goes to the socket. */
const CHAT_URL = "http://hn-host/llm/v1/chat/completions";
/** The limit of `model.call` in the specs, in characters. */
const MAX_BODY = 4_194_304;
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

export function ulid(): string {
  let time = "";
  for (let rest = Date.now(); time.length < 10; rest = Math.floor(rest / 32)) {
    time = CROCKFORD.charAt(rest % 32) + time;
  }
  return time + Array.from(randomBytes(16), (byte) => CROCKFORD.charAt(byte % 32)).join("");
}

const empty = (status: number) => new Response(null, { status });

/** Model calls over the host socket, in the shape of a `fetch` (ADR-0042). */
export class ModelCalls {
  readonly #host: Host;
  /** Takes the next piece of an open call, by its id. */
  readonly #open = new Map<string, (data: string) => void>();

  constructor(host: Host) {
    this.#host = host;
  }

  /** A piece for a call that is over here is late, not wrong: the host had sent it before it heard of the cancel. */
  chunk({ call_id, data }: ModelChunk): void {
    this.#open.get(call_id)?.(data);
  }

  /**
   * Only the three `x-hn-` headers and the body go to the host. The OpenAI client also sets a key and organisation
   * headers from the environment (C-21).
   */
  async fetch(input: string | URL | Request, init: RequestInit = {}): Promise<Response> {
    const { body, signal } = init;
    signal?.throwIfAborted();
    if ((input instanceof Request ? input.url : String(input)) !== CHAT_URL) return empty(404);
    if (typeof body !== "string") return empty(400);
    if (body.length > MAX_BODY) return empty(413);
    const headers = new Headers(init.headers);
    // The host checks these like everything else that agentd sends.
    const header = (name: string) => headers.get(name) ?? "";
    const handle = header("x-hn-run");
    const tier = header("x-hn-tier") as ModelCall["tier"];
    return this.#start({ handle, call_id: ulid(), job: header("x-hn-job"), tier, body }, signal);
  }

  #start(params: ModelCall, signal: AbortSignal | null | undefined): Promise<Response> {
    const { handle, call_id } = params;
    const { promise, resolve, reject } = Promise.withResolvers<Response>();
    const encoder = new TextEncoder();
    /** Set by the first piece. */
    let out: ReadableStreamDefaultController<Uint8Array> | undefined;
    const close = () => {
      this.#open.delete(call_id);
      signal?.removeEventListener("abort", abort);
    };
    const cancel = () => {
      close();
      this.#host.notify("model.cancel", { handle, call_id });
    };
    const fail = (error: unknown) => (out ? out.error(error) : reject(error));
    const abort = () => {
      cancel();
      fail(signal?.reason);
    };
    this.#open.set(call_id, (data) => {
      if (!out) {
        const start = (c: ReadableStreamDefaultController<Uint8Array>) => {
          out = c;
        };
        const headers = { "content-type": "application/json" };
        resolve(new Response(new ReadableStream({ start, cancel }), { headers }));
      }
      out?.enqueue(encoder.encode(data));
    });
    signal?.addEventListener("abort", abort);
    this.#host.call("model.call", params).then(
      (result) => {
        if (!this.#open.has(call_id)) return;
        close();
        const status = result.status === "answered" ? result.http_status : 403;
        if (!out) resolve(empty(status));
        else if (status < 300) out.close();
        else fail(new HostSocketError("host.answer_cut"));
      },
      (error) => {
        if (!this.#open.has(call_id)) return;
        close();
        fail(error);
      },
    );
    return promise;
  }
}
