/** Deterministic test time. Never reads the wall clock; moves only when a test says so, and only forward. */
const DEFAULT_START = "2026-01-01T00:00:00.000Z";

function toMs(at: string | number, what: string): number {
  const ms = typeof at === "number" ? at : Date.parse(at);
  if (!Number.isFinite(ms))
    throw new RangeError(`FakeClock: invalid ${what} ${JSON.stringify(at)}`);
  return ms;
}

export class FakeClock {
  #now: number;

  constructor(start: string | number = DEFAULT_START) {
    this.#now = toMs(start, "start");
  }

  /** Epoch milliseconds. */
  now(): number {
    return this.#now;
  }

  /** ISO 8601 in UTC (`...Z`), the form spec timestamps use. */
  iso(): string {
    return new Date(this.#now).toISOString();
  }

  /** Moves forward by `ms` (finite, non-negative). */
  advance(ms: number): this {
    if (!Number.isFinite(ms) || ms < 0) {
      throw new RangeError(`FakeClock: advance needs a finite non-negative ms, got ${ms}`);
    }
    this.#now += ms;
    return this;
  }

  /** Jumps to `to`; the clock is monotonic, so an earlier time throws. */
  set(to: string | number): this {
    const ms = toMs(to, "time");
    if (ms < this.#now) throw new RangeError("FakeClock: set would move time backwards");
    this.#now = ms;
    return this;
  }
}
