import type { Redacted } from "@hn/log";
import type { DataClass, ModelRouting, ModelTier } from "@hn/spec-schema";
import type { Store } from "../store/index";

export type EgressErrorCode =
  /** Not an https address with a host name, or a name that leads to an address which is not public. */
  | "egress.address_refused"
  | "egress.unreachable"
  /** The file of the model providers is not valid. */
  | "egress.bad_providers"
  /** All runs together have spent the budget of this window, or of this week. */
  | "egress.window_limit"
  | "egress.weekly_limit";

/** Messages never hold an address, a header or a body (C-21, C-26). */
export class EgressError extends Error {
  override readonly name = "EgressError";
  readonly code: EgressErrorCode;

  constructor(code: EgressErrorCode, detail: string) {
    super(`${code}: ${detail}`);
    this.code = code;
  }
}

/** A server outside this node. Comes from the host's own configuration, never from a child. */
export interface Remote {
  /** https, with a host name. For a provider the base URL, such as `https://api.example.com/v1`. */
  readonly url: string;
  /** Vault reference of the bearer token. Only this server ever gets it (C-21). */
  readonly secretRef?: string;
}

/** A run as the gateway sees it. */
export interface CallingRun {
  readonly id: string;
  readonly tier: ModelTier;
  /** The most private data class that the run has seen (C-04). */
  readonly mark: DataClass;
  /**
   * Counts one model request as a turn, right before it goes out. Undefined when the run may not make it. The result
   * takes what the request cost in USD, once, also when the run is over by then (C-10, C-11).
   */
  begin(isPaid: boolean): ((usd: number) => void) | undefined;
}

/** The child at the other end of one socket. */
export interface ChildRuns {
  /** The live run that this handle stands for on this socket. Undefined for any other handle (C-09, C-10). */
  run(handle: string): CallingRun | undefined;
}

export interface Outbound {
  readonly method: string;
  readonly url: URL;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: Uint8Array;
  readonly signal?: AbortSignal;
}

/** Sends one request. Redirects are not followed. Rejects with an EgressError when there is no response. */
export type Dial = (request: Outbound) => Promise<Response>;

/** Which models there are, who serves them and what they may cost. A gateway keeps the one that it was made with. */
export interface ModelSetup {
  /** Undefined when there is no valid one. Then nothing can be routed. */
  readonly routing: ModelRouting | undefined;
  /** Model providers by the name that the routing gives them. */
  readonly providers: ReadonlyMap<string, Remote>;
  /** The port of the model server on this machine. */
  readonly llamaServerPort?: number;
}

export interface EgressOptions {
  store: Store;
  /** The model routing file. When it is missing, invalid or a draft, no cloud tier can be reached. */
  routingFile: string;
  /** Model providers by the name that the routing gives them. */
  providers: ReadonlyMap<string, Remote>;
  /** Remote MCP servers by id. */
  mcpServers: ReadonlyMap<string, Remote>;
  /** The port of the llama-server that the host started. The local tier reaches nothing else (C-04). */
  llamaServerPort?: number;
  secret: (ref: string) => Redacted<string> | undefined;
  /** Epoch milliseconds. */
  now: () => number;
  /** For tests. */
  dialRemote?: Dial;
  /** An error of the host that the caller saw only as a status. Log its code (C-26). */
  onFault?: (error: unknown) => void;
}

/** USD of all runs together. A limit is null when none is set; then nothing paid goes out. */
interface Spending<Reset> {
  limit: number | null;
  /** Open requests count, too, so it can be above the limit. */
  spent: number;
  /** Epoch milliseconds. */
  resetsAt: Reset;
}

export interface Budget {
  /** Of 8 hours. Null when none is open. */
  window: Spending<number | null>;
  week: Spending<number>;
}

/** The largest request body, in bytes. */
export const MAX_BODY_BYTES = 8 * 1024 * 1024;
