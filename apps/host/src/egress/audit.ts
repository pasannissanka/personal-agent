import type { Store } from "../store/index";

export interface EgressEntry {
  route: "llm" | "mcp";
  runId: string;
  url: URL;
  bytesOut: number;
  /** USD, as far as it is known. Null for what is not metered. */
  cost: number | null;
  /** When the window of a paid request began. Null for any other. */
  windowStart: number | null;
}

const WINDOW_MS = 8 * 60 * 60_000;

/** Midnight on this machine's clock, so many days after the day of `at`. Days are not all 24 hours long. */
function midnight(at: number, days: number): number {
  const day = new Date(at);
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() + days).getTime();
}

/** Monday 00:00 of the week of `at`. */
export const weekStart = (at: number): number => midnight(at, -((new Date(at).getDay() + 6) % 7));
/** Monday 00:00 after a week that began then. */
export const weekEnd = (start: number): number => midnight(start, 7);
/** When a window that began then is over. */
export const windowEnd = (start: number): number => start + WINDOW_MS;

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
  begin({ route, runId, url, bytesOut, cost, windowStart }: EgressEntry): number {
    const host = `${url.hostname}:${url.port || (url.protocol === "https:" ? 443 : 80)}`;
    const row = this.#store.get(
      "INSERT INTO egress_log (at, run_id, route, host, bytes_out, cost, window_start) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING seq",
      this.#now(),
      runId,
      route,
      host,
      bytesOut,
      cost,
      windowStart,
    );
    return row?.seq as number;
  }

  /** When the window that is open at `now` began, if there is one (ADR-0047). */
  windowStart(now: number): number | undefined {
    const sql =
      "SELECT max(window_start) AS start FROM egress_log WHERE window_start > ? AND window_start <= ?";
    const start = this.#store.get(sql, now - WINDOW_MS, now)?.start;
    return start == null ? undefined : Number(start);
  }

  /** What all runs have spent in the window that began then, in USD. Open requests count, too. */
  spentInWindow(start: number): number {
    const sql = "SELECT total(cost) AS usd FROM egress_log WHERE window_start = ?";
    return Number(this.#store.get(sql, start)?.usd);
  }

  /** The same for a week that began then. */
  spentInWeek(start: number): number {
    const sql = "SELECT total(cost) AS usd FROM egress_log WHERE at >= ? AND at < ?";
    return Number(this.#store.get(sql, start, weekEnd(start))?.usd);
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
