import type { Store } from "../store/index";

export interface EgressEntry {
  route: "llm" | "mcp";
  runId: string;
  url: URL;
  bytesOut: number;
  /** USD, as far as it is known. Null for what is not metered. */
  cost: number | null;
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

/** The only record of network traffic and its cost (C-26, ADR-0047): who, where and how much, never what. */
export class EgressLog {
  readonly #store: Store;
  readonly #now: () => number;

  constructor(store: Store, now: () => number) {
    this.#store = store;
    this.#now = now;
  }

  /** Before the request goes out. Throws when it cannot be recorded; then it must not go out. */
  begin({ route, runId, url, bytesOut, cost }: EgressEntry): number {
    const host = `${url.hostname}:${url.port || (url.protocol === "https:" ? 443 : 80)}`;
    const row = this.#store.get(
      "INSERT INTO egress_log (at, run_id, route, host, bytes_out, cost) VALUES (?, ?, ?, ?, ?, ?) RETURNING seq",
      this.#now(),
      runId,
      route,
      host,
      bytesOut,
      cost,
    );
    return row?.seq as number;
  }

  /** What all runs have spent since midnight on this machine's clock, in USD. Open requests count, too. */
  spentToday(): number {
    const now = new Date(this.#now());
    // Not 24 hours apart when the clocks change.
    const midnight = (days: number) =>
      new Date(now.getFullYear(), now.getMonth(), now.getDate() + days).getTime();
    const sql = "SELECT total(cost) AS usd FROM egress_log WHERE at >= ? AND at < ?";
    return Number(this.#store.get(sql, midnight(0), midnight(1))?.usd);
  }

  end(
    seq: number,
    outcome: Outcome,
    status: number | null,
    bytesIn: number,
    cost: number | null,
  ): void {
    this.#store.run(
      "UPDATE egress_log SET outcome = ?, status = ?, bytes_in = ?, cost = ? WHERE seq = ?",
      outcome,
      status,
      bytesIn,
      cost,
      seq,
    );
  }
}
