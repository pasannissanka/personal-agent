import type { Store } from "../store/index";

export interface EgressEntry {
  route: "llm" | "mcp";
  runId: string;
  url: URL;
  bytesOut: number;
}

export type Outcome =
  | "complete"
  /** The answer broke off. */
  | "cut"
  /** The caller stopped. */
  | "cancelled"
  /** Not a 2xx answer: its body was not read. */
  | "discarded"
  /** Nothing was sent, because the address is not a public one. */
  | "refused"
  | "unreachable";

/** The only record of network traffic (C-26): who, where and how much, never what. */
export class EgressLog {
  readonly #store: Store;
  readonly #now: () => number;

  constructor(store: Store, now: () => number) {
    this.#store = store;
    this.#now = now;
  }

  /** Before the request goes out. Throws when it cannot be recorded; then it must not go out. */
  begin({ route, runId, url, bytesOut }: EgressEntry): number {
    const host = `${url.hostname}:${url.port || (url.protocol === "https:" ? 443 : 80)}`;
    const row = this.#store.get(
      "INSERT INTO egress_log (at, run_id, route, host, bytes_out) VALUES (?, ?, ?, ?, ?) RETURNING seq",
      this.#now(),
      runId,
      route,
      host,
      bytesOut,
    );
    return row?.seq as number;
  }

  end(seq: number, outcome: Outcome, status: number | null, bytesIn: number): void {
    this.#store.run(
      "UPDATE egress_log SET outcome = ?, status = ?, bytes_in = ? WHERE seq = ?",
      outcome,
      status,
      bytesIn,
      seq,
    );
  }
}
