/**
 * Seeded randomness for factories: the same seed gives the same values on every run and platform. Not for
 * anything security-related. Seed hashing is cyrb53-style; the generator is sfc32 (both public domain).
 */
import type { FakeClock } from "./clock";

export interface Rng {
  /** Uniform in [0, 1). */
  next(): number;
  /** Uniform integer in [min, max], both inclusive. */
  int(min: number, max: number): number;
  /** One element of a non-empty list. */
  pick<T>(items: readonly T[]): T;
  /** An independent stream for `label`; deterministic and leaves this stream untouched. */
  fork(label: string): Rng;
}

/** Four 32-bit words from a string. */
function hash(input: string): [number, number, number, number] {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return [h1 >>> 0, h2 >>> 0, (h1 ^ h2) >>> 0, (h1 + h2) >>> 0];
}

function sfc32(seedKey: string): () => number {
  let [a, b, c, d] = hash(seedKey);
  const step = (): number => {
    a >>>= 0;
    b >>>= 0;
    c >>>= 0;
    d >>>= 0;
    let t = (a + b) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    d = (d + 1) | 0;
    t = (t + d) | 0;
    c = (c + t) | 0;
    return (t >>> 0) / 4294967296;
  };
  for (let i = 0; i < 12; i++) step(); // mix the seed in
  return step;
}

function rngFor(seedKey: string): Rng {
  const step = sfc32(seedKey);
  return {
    next: step,
    int(min, max) {
      if (!Number.isInteger(min) || !Number.isInteger(max) || max < min) {
        throw new RangeError(`rng.int: bad bounds ${min}..${max}`);
      }
      return min + Math.floor(step() * (max - min + 1));
    },
    pick(items) {
      if (items.length === 0) throw new RangeError("rng.pick: empty list");
      return items[Math.floor(step() * items.length)] as (typeof items)[number];
    },
    fork: (label) => rngFor(`${seedKey}\u0000${label}`),
  };
}

export function createRng(seed: string | number): Rng {
  return rngFor(`${typeof seed}:${seed}`);
}

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** A ULID: 48-bit `clock` time, then 80 bits from `rng`. Sorts by time, like real ULIDs. */
export function ulid(rng: Rng, clock: FakeClock): string {
  let time = clock.now();
  if (!Number.isInteger(time) || time < 0 || time >= 2 ** 48) {
    throw new RangeError(`ulid: time ${time} is outside 48 bits`);
  }
  let head = "";
  for (let i = 0; i < 10; i++) {
    head = CROCKFORD[time % 32] + head;
    time = Math.floor(time / 32);
  }
  let tail = "";
  for (let i = 0; i < 16; i++) tail += CROCKFORD[rng.int(0, 31)];
  return head + tail;
}
