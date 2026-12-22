/**
 * Seeded factories for the v0 personal data model (the core entities of @hn/spec-schema, ADR-0008).
 * Every value is built from a seed and a FakeClock, then validated against the entity's Zod schema, so a
 * factory row is valid by construction and the same seed gives byte-identical data. People come only
 * from PERSONAS (C-28).
 */
import { CORE_ENTITIES } from "@hn/spec-schema";
import { FakeClock } from "./clock";
import { PERSONAS } from "./personas";
import { createRng, type Rng, ulid } from "./random";

export type CoreEntityType = keyof typeof CORE_ENTITIES;

export const CORE_ENTITY_TYPES: readonly CoreEntityType[] = Object.freeze(
  (Object.keys(CORE_ENTITIES) as CoreEntityType[]).sort(),
);

type Row = Record<string, unknown>;
interface Ref {
  type: string;
  id: string;
}

interface Ctx {
  rng: Rng;
  clock: FakeClock;
  /** A ref to an entity of `type`: one already built in the dataset, or a fresh id when there is none. */
  ref(type: CoreEntityType): Ref;
}

const HOUR = 3_600_000;
const LOCAL_ONLY_ROWS: ReadonlySet<CoreEntityType> = new Set(["document", "transaction"]);

/** `clock` time plus a seeded offset of 0..`maxHours` hours, as a spec Timestamp. */
const at = (c: Ctx, maxHours = 72, plus = 0): string =>
  new Date(c.clock.now() + c.rng.int(0, maxHours) * HOUR + plus).toISOString();

const span = (c: Ctx, hours: number) => {
  const start = at(c);
  return { start, end: new Date(Date.parse(start) + hours * HOUR).toISOString() };
};

const BUILDERS: Record<CoreEntityType, (c: Ctx) => Row> = {
  person: (c) => {
    const p = c.rng.pick(PERSONAS);
    return {
      kind: "person",
      names: [p.name],
      handles: [
        { kind: "email", value: p.email },
        { kind: "phone", value: p.phone },
      ],
      role: p.role,
      importance: c.rng.int(0, 3),
    };
  },
  place: (c) => {
    const [label, kind] = c.rng.pick([
      ["Home", "home"],
      ["Office", "work"],
      ["Riverside gym", "gym"],
      ["City airport", "airport"],
    ] as const);
    return {
      label,
      kind,
      coordinates: { lat: c.rng.int(-8_999, 8_999) / 100, lon: c.rng.int(-17_999, 17_999) / 100 },
    };
  },
  calendar_event: (c) => ({
    kind: c.rng.pick(["event", "shift"]),
    title: c.rng.pick(["Team sync", "Dentist", "Night shift", "Lunch"]),
    fixed: c.rng.next() < 0.5,
    ...span(c, c.rng.int(1, 8)),
    place_ref: c.ref("place"),
    participants: [{ person_ref: c.ref("person"), role: "attendee" }],
  }),
  task: (c) => ({
    kind: c.rng.pick(["task", "commitment"]),
    title: c.rng.pick(["Renew passport", "Book car service", "Reply to landlord", "Buy groceries"]),
    priority: c.rng.int(0, 3),
    status: c.rng.pick(["todo", "in_progress", "done", "cancelled"]),
    due: at(c, 240),
    effort_minutes: c.rng.int(5, 240),
  }),
  goal: (c) => ({
    kind: "fitness",
    target: c.rng.pick(["Run 3 times a week", "Sleep 8 hours", "Walk 10k steps daily"]),
    cadence: "weekly",
    value: c.rng.int(0, 10),
    unit: "sessions",
    measured_at: at(c),
  }),
  document: (c) => ({
    kind: c.rng.pick(["document", "message"]),
    subject_stub: c.rng.pick(["Lease renewal", "Shift swap", "Trip notes"]),
    body_ref: `blob:${ulid(c.rng, c.clock)}`,
    author_ref: c.ref("person"),
    authored_at: at(c),
    participants: [{ person_ref: c.ref("person") }],
  }),
  transaction: (c) => ({
    kind: "transaction",
    merchant: c.rng.pick(["Corner Cafe", "Green Grocer", "Metro Transit"]),
    category: c.rng.pick(["food", "transport", "household"]),
    amount: `-${c.rng.int(1, 200)}.${String(c.rng.int(0, 99)).padStart(2, "0")}`,
    currency: "USD",
    start: at(c),
  }),
  trip: (c) => {
    const depart = at(c, 240);
    return {
      kind: "trip",
      ...span(c, 72),
      legs: [
        {
          from_ref: c.ref("place"),
          to_ref: c.ref("place"),
          depart,
          arrive: new Date(Date.parse(depart) + c.rng.int(1, 12) * HOUR).toISOString(),
        },
      ],
    };
  },
  post: (c) => ({
    kind: "post",
    channel: c.rng.pick(["blog", "newsletter"]),
    draft: c.rng.pick(["Notes from a week of early shifts.", "What I learned planning a trip."]),
    author_ref: c.ref("person"),
    authored_at: at(c),
  }),
  metric: (c) => ({
    kind: "steps",
    value: c.rng.int(0, 20_000),
    unit: "steps",
    measured_at: at(c),
  }),
  plan_block: (c) => ({
    block_type: c.rng.pick(["focus", "rest", "commute"]),
    locked: c.rng.next() < 0.3,
    reason_codes: [c.rng.pick(["deep_work", "recovery", "travel"])],
    ...span(c, c.rng.int(1, 3)),
  }),
};

function build(type: CoreEntityType, c: Ctx, overrides: Row = {}): Row {
  const row: Row = {
    id: ulid(c.rng, c.clock),
    data_class: LOCAL_ONLY_ROWS.has(type) ? "local_only" : "pseudonymizable",
    trust: "user",
    provenance: { source: "testkit" },
    created_at: c.clock.iso(),
    updated_at: c.clock.iso(),
    ...BUILDERS[type](c),
    ...overrides,
  };
  const parsed = CORE_ENTITIES[type].safeParse(row);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new Error(
      `testkit makeEntity(${type}): invalid at ${JSON.stringify(first?.path ?? [])}: ${first?.message}`,
    );
  }
  return parsed.data as Row;
}

export interface MakeOptions {
  seed?: string | number;
  clock?: FakeClock;
  /** Shallow field overrides; the result is validated again. */
  overrides?: Row;
}

/** One valid entity of `type`. Refs point to fresh ids; use makeDataset for rows that refer to each other. */
export function makeEntity(type: CoreEntityType, opts: MakeOptions = {}): Row {
  const rng = createRng(opts.seed ?? 0).fork(type);
  const clock = opts.clock ?? new FakeClock();
  const ctx: Ctx = { rng, clock, ref: (t) => ({ type: t, id: ulid(rng, clock) }) };
  return build(type, ctx, opts.overrides);
}

export interface DatasetOptions {
  clock?: FakeClock;
  /** Entities per type (default 2). */
  perType?: number;
}

/** People and places first, so every other row's refs point to rows in the dataset. */
const BUILD_ORDER: readonly CoreEntityType[] = [
  "person",
  "place",
  ...CORE_ENTITY_TYPES.filter((t) => t !== "person" && t !== "place"),
];

/** `perType` valid entities of every core type, keyed in CORE_ENTITY_TYPES order. */
export function makeDataset(
  seed: string | number,
  opts: DatasetOptions = {},
): Record<CoreEntityType, Row[]> {
  const perType = opts.perType ?? 2;
  if (!Number.isInteger(perType) || perType < 1) {
    throw new RangeError(`makeDataset: perType must be a positive integer, got ${perType}`);
  }
  const clock = opts.clock ?? new FakeClock();
  const root = createRng(seed);
  const built = new Map<CoreEntityType, Row[]>();
  for (const type of BUILD_ORDER) {
    const rng = root.fork(type);
    const ctx: Ctx = {
      rng,
      clock,
      ref: (t) => {
        const pool = built.get(t);
        return { type: t, id: pool ? String(rng.pick(pool).id) : ulid(rng, clock) };
      },
    };
    built.set(
      type,
      Array.from({ length: perType }, () => build(type, ctx)),
    );
  }
  return Object.fromEntries(CORE_ENTITY_TYPES.map((t) => [t, built.get(t) ?? []])) as Record<
    CoreEntityType,
    Row[]
  >;
}
