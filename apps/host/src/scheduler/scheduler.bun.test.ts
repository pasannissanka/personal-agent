import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspect } from "node:util";
import { redact } from "@hn/log";
import type { LogEvent } from "@hn/spec-schema";
import { createRng, FakeClock, ulid } from "@hn/testkit";
import type { PlatformPort } from "../platform";
import { EventLog, openStore, type Store } from "../store";
import { ScheduleError, Scheduler, scheduleProjector, type Timing } from "./index";

type Json = Record<string, unknown>;

const CANARY = "zzcanaryqqqqqqqq";
const T0 = "2026-05-01T00:00:00.000Z";
const at = (iso: string) => Date.parse(iso);
const MIN = 60_000;
const dirs: string[] = [];
const stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** Ids and event times from a seed, so that two nodes running one script write the same events. */
function stamper(seed = "scheduler") {
  const clock = new FakeClock();
  const rng = createRng(seed);
  return () => {
    clock.advance(1000);
    return {
      id: ulid(rng, clock),
      clock: { physical: clock.now(), logical: 0, node: "node-test" },
    };
  };
}
const stamp = stamper("shared");
const platform: PlatformPort = { databaseKey: async () => redact(new Uint8Array(32).fill(7)) };
function tempPath(): string {
  const dir = mkdtempSync(join(tmpdir(), "hn-scheduler-"));
  dirs.push(dir);
  return join(dir, "node.db");
}
async function setup(start: string | number = T0, path = tempPath(), stamps = stamper()) {
  const store = await openStore({ path, platform });
  stores.push(store);
  const log = new EventLog(store, [scheduleProjector]);
  // `time` can be swapped, because FakeClock itself never goes back.
  const node = { store, log, path, time: new FakeClock(start), unusable: [] as string[] };
  const now = () => node.time.now();
  const onUnusable = (id: string) => node.unusable.push(id);
  const options = { store, log, stamp: stamps, now, onUnusable };
  return Object.assign(node, { scheduler: new Scheduler(options) });
}
type Node = Awaited<ReturnType<typeof setup>>;

const events = (s: Store): LogEvent[] =>
  s.all("SELECT body FROM event ORDER BY seq").map((r) => JSON.parse(String(r.body)));
const snapshot = (n: Node) => ({ events: events(n.store), hash: n.log.stateHash() });
/** The call throws a ScheduleError, changes nothing and puts no input in the error (C-26). */
function refused(n: Node, fn: () => unknown, code: string) {
  const before = snapshot(n);
  let e = {} as ScheduleError;
  try {
    fn();
  } catch (caught) {
    e = caught as ScheduleError;
  }
  expect(e).toBeInstanceOf(ScheduleError);
  expect(e.code as string).toBe(code);
  expect([e.message, e.stack, String(e.cause), inspect(e)].join("\n")).not.toContain(CANARY);
  expect(snapshot(n)).toEqual(before);
}
function quiet(n: Node, fn: () => unknown, expected: unknown) {
  const before = snapshot(n);
  expect(fn()).toEqual(expected);
  expect(snapshot(n)).toEqual(before);
}
const every = (every_minutes: number): Timing => ({ every_minutes });
const daily = (daily_at: string, time_zone = "America/New_York"): Timing => ({
  daily_at,
  time_zone,
});
const slots = (n: Node) => n.scheduler.tick().map((f) => [f.name, f.slot]);

describe("set, remove and list", () => {
  // biome-ignore format: compact table of name and timing
  test.each<[string, unknown]>([
    ["a", { every_minutes: 0 }], ["a", { every_minutes: 10081 }], ["a", { every_minutes: 1.5 }],
    ["a", { every_minutes: "5" }], ["a", { every_minutes: 5, [CANARY]: 1 }], ["a", {}], ["a", null],
    ["a", daily("24:00")], ["a", daily("6:00")], ["a", daily("06:60")], ["a", daily(CANARY)],
    ["a", daily("06:00", CANARY)], ["a", daily("06:00", "+05:30")], ["a", { daily_at: "06:00" }],
    ["a", { ...daily("06:00"), every_minutes: 5 }], ["a", { ...daily("06:00"), [CANARY]: 1 }],
    ["", every(5)], ["1a", every(5)], [`A${CANARY}`, every(5)], [`${CANARY} x`, every(5)],
    ["a".repeat(65), every(5)],
  ])("C-26 refuses name %j with timing %j", async (name, timing) => {
    const n = await setup();
    refused(n, () => n.scheduler.set(name, timing as Timing), "schedule.invalid_timing");
  });

  test("set appends one schedule.set and accepts the limits", async () => {
    const n = await setup();
    const result = n.scheduler.set("water.plants_1-a", every(10080));
    const [event] = events(n.store);
    const id = event?.id ?? "";
    const nextAt = at(T0) + 10080 * MIN;
    expect(result).toEqual({ id, name: "water.plants_1-a", timing: every(10080), nextAt });
    expect(events(n.store)).toHaveLength(1);
    expect(event).toMatchObject({
      kind: "schedule.set",
      entity_ref: { type: "schedule", id },
      trust: "system",
      data_class: "local_only",
    });
    expect(event?.payload).toEqual({ name: result.name, timing: every(10080), next_at: nextAt });
    expect(n.scheduler.set("a".repeat(64), every(1)).nextAt).toBe(at(T0) + MIN);
  });

  test("the same timing keeps an overdue slot, a different one replaces the schedule", async () => {
    const n = await setup();
    const first = n.scheduler.set("b", daily("06:00", "Asia/Colombo"));
    const other = n.scheduler.set("a", every(10));
    n.time.advance(3 * 24 * 60 * MIN);
    quiet(n, () => n.scheduler.set("b", { time_zone: "Asia/Colombo", daily_at: "06:00" }), first);
    quiet(n, () => n.scheduler.set("a", every(10)), other);
    const next = n.scheduler.set("a", every(20));
    expect(next.id).not.toBe(other.id);
    expect(next.nextAt).toBe(n.time.now() + 20 * MIN);
    expect(n.scheduler.list()).toEqual([next, first]);
  });

  test("remove appends schedule.removed, refuses an unknown name and frees the name", async () => {
    const n = await setup();
    const first = n.scheduler.set("a", every(5));
    refused(n, () => n.scheduler.remove(CANARY), "schedule.unknown");
    n.scheduler.remove("a");
    expect(events(n.store).at(-1)).toMatchObject({
      kind: "schedule.removed",
      payload: {},
      entity_ref: { type: "schedule", id: first.id },
      trust: "system",
      data_class: "local_only",
    });
    expect(n.scheduler.list()).toEqual([]);
    refused(n, () => n.scheduler.remove("a"), "schedule.unknown");
    expect(n.scheduler.set("a", every(5)).id).not.toBe(first.id);
  });
});

describe("tick", () => {
  test("is quiet until due, then fires in order of stored next_at and id, once", async () => {
    const n = await setup();
    quiet(n, () => n.scheduler.tick(), []);
    const ten = n.scheduler.set("ten", every(10));
    const b = n.scheduler.set("b", every(7));
    const a = n.scheduler.set("a", every(7));
    n.time.advance(7 * MIN - 1);
    quiet(n, () => n.scheduler.tick(), []);
    n.time.advance(18 * MIN + 1);
    // Due since minutes 7, 7 and 10; the latest missed slots are 21, 21 and 20.
    const slot = at(T0) + 21 * MIN;
    const fired = n.scheduler.tick();
    expect(fired).toEqual([
      { id: b.id, name: "b", slot },
      { id: a.id, name: "a", slot },
      { id: ten.id, name: "ten", slot: at(T0) + 20 * MIN },
    ]);
    const written = events(n.store).slice(3);
    expect(written.map((e) => e.entity_ref.id)).toEqual(fired.map((f) => f.id));
    expect(written[0]).toMatchObject({
      kind: "schedule.fired",
      entity_ref: { type: "schedule" },
      trust: "system",
      data_class: "local_only",
    });
    expect(written[0]?.payload).toEqual({ slot, next_at: at(T0) + 28 * MIN });
    expect(n.scheduler.list().map((s) => s.nextAt)).toEqual(
      [28, 28, 30].map((m) => at(T0) + m * MIN),
    );
    quiet(n, () => n.scheduler.tick(), []);
  });

  test("appends the events of one tick all or none", async () => {
    const n = await setup();
    n.scheduler.set("a", every(1));
    n.scheduler.set("b", every(1));
    n.time.advance(MIN);
    n.store.run(
      `CREATE TEMP TRIGGER test_full BEFORE INSERT ON main.event WHEN EXISTS (SELECT 1 FROM main.event WHERE body LIKE '%"schedule.fired"%') BEGIN SELECT RAISE(ABORT, 'full'); END`,
    );
    const before = snapshot(n);
    expect(() => n.scheduler.tick()).toThrow();
    expect(snapshot(n)).toEqual(before);
  });

  test("a reopened store catches up once, on the original grid", async () => {
    const stamps = stamper();
    const n = await setup(T0, tempPath(), stamps);
    n.scheduler.set("a", every(10));
    n.scheduler.set("d", daily("06:00", "Asia/Colombo"));
    n.store.close();
    const again = await setup("2026-05-05T03:07:00.000Z", n.path, stamps);
    expect(slots(again)).toEqual([
      ["a", at("2026-05-05T03:00:00Z")],
      ["d", at("2026-05-05T00:30:00Z")],
    ]);
    expect(again.scheduler.list().map((s) => s.nextAt)).toEqual([
      at("2026-05-05T03:10:00Z"),
      at("2026-05-06T00:30:00Z"),
    ]);
    quiet(again, () => again.scheduler.tick(), []);
  });

  test("a clock that goes back fires no slot twice", async () => {
    const n = await setup();
    n.scheduler.set("a", every(10));
    n.time.advance(15 * MIN);
    expect(slots(n)).toEqual([["a", at(T0) + 10 * MIN]]);
    for (const minute of [5, 10, 19]) {
      n.time = new FakeClock(at(T0) + minute * MIN);
      quiet(n, () => n.scheduler.tick(), []);
    }
    n.time = new FakeClock(at(T0) + 20 * MIN);
    expect(slots(n)).toEqual([["a", at(T0) + 20 * MIN]]);
  });

  // biome-ignore format: start, wall time, zone, the first slot and the one after it
  test.each([
    ["2026-03-08T05:00Z", "02:30", "America/New_York", "2026-03-08T07:30Z", "2026-03-09T06:30Z"],
    ["2026-11-01T04:00Z", "01:30", "America/New_York", "2026-11-01T05:30Z", "2026-11-02T06:30Z"],
    ["2026-03-07T12:00Z", "06:00", "America/New_York", "2026-03-08T10:00Z", "2026-03-09T10:00Z"],
    ["2026-10-31T11:00Z", "06:00", "America/New_York", "2026-11-01T11:00Z", "2026-11-02T11:00Z"],
    ["2026-05-01T00:00Z", "06:00", "Asia/Colombo", "2026-05-01T00:30Z", "2026-05-02T00:30Z"],
  ])("from %s, %s in %s fires at %s and then %s", async (start, time, zone, first, second) => {
    const n = await setup(start);
    expect(n.scheduler.set("d", daily(time, zone)).nextAt).toBe(at(first));
    n.time.set(first);
    expect(slots(n)).toEqual([["d", at(first)]]);
    expect(n.scheduler.list()[0]?.nextAt).toBe(at(second));
    n.time.set(at(second) - 1);
    quiet(n, () => n.scheduler.tick(), []);
  });

  test.each([
    ["2026-05-01T00:30Z", "06:00", "Asia/Colombo", "2026-05-02T00:30Z"],
    ["2026-11-01T06:00Z", "01:30", "America/New_York", "2026-11-02T06:30Z"],
  ])(
    "set at %s for %s in %s takes the first slot strictly after",
    async (start, time, zone, next) => {
      const n = await setup(start);
      expect(n.scheduler.set("d", daily(time, zone)).nextAt).toBe(at(next));
    },
  );

  test("an event that the log skips is not a new one", async () => {
    let fixed: ReturnType<typeof stamp> | undefined = stamp();
    const same = fixed;
    const n = await setup(T0, tempPath(), () => fixed ?? stamp());
    n.scheduler.set("a", every(1));
    fixed = undefined;
    n.scheduler.remove("a");
    fixed = same;
    const before = snapshot(n);
    expect(() => n.scheduler.set("a", every(1))).toThrow();
    expect(snapshot(n)).toEqual(before);
    fixed = undefined;
    n.scheduler.set("b", every(1));
    n.time.advance(MIN);
    const log = { append: () => 0 } as unknown as EventLog;
    const now = () => n.time.now();
    const stuck = new Scheduler({ store: n.store, log, stamp, now, onUnusable: () => {} });
    const due = snapshot(n);
    expect(() => stuck.tick()).toThrow();
    expect(snapshot(n)).toEqual(due);
  });
});

describe("replay", () => {
  async function script() {
    const n = await setup();
    n.scheduler.set("a", every(10));
    n.scheduler.set("b", daily("06:00", "Asia/Colombo"));
    n.scheduler.set("c", every(5));
    n.time.advance(60 * MIN);
    n.scheduler.tick();
    n.scheduler.set("a", every(20));
    n.scheduler.remove("c");
    return n;
  }
  test("gives the same state, and the same script gives the same hash on another node", async () => {
    const n = await script();
    const before = { list: n.scheduler.list(), hash: n.log.stateHash() };
    expect(n.log.replay()).toBe(before.hash);
    expect(n.scheduler.list()).toEqual(before.list);
    expect((await script()).log.stateHash()).toBe(before.hash);
  });

  const event = (
    kind: string,
    payload: Json,
    id?: string,
    extra: Partial<LogEvent> = {},
  ): LogEvent => {
    const s = stamp();
    return {
      ...s,
      source: "test",
      kind,
      entity_ref: { type: "schedule", id: id ?? s.id },
      payload,
      provenance: { source: "testkit" },
      trust: "system",
      data_class: "local_only",
      ...extra,
    };
  };
  const ZONE = daily("06:00", "Nowhere/Atlantis");
  const made = (over: Json = {}, extra: Partial<LogEvent> = {}, id?: string) =>
    event(
      "schedule.set",
      JSON.parse(JSON.stringify({ name: "a", timing: ZONE, next_at: 1000, ...over })),
      id,
      extra,
    );
  const fired = (id: string, slot: number, next_at: number, over: Json = {}) =>
    event("schedule.fired", { slot, next_at, ...over }, id);

  test("accepts well-formed events, even with a time zone this machine does not know", async () => {
    const n = await setup();
    const first = made();
    expect(n.log.append([first, fired(first.id, 1000, 2000)])).toBe(2);
    expect(n.scheduler.list()).toEqual([{ id: first.id, name: "a", timing: ZONE, nextAt: 2000 }]);
    expect(n.log.append([event("schedule.removed", {}, first.id)])).toBe(1);
    expect(n.scheduler.list()).toEqual([]);
  });

  test("a zone that this machine does not know stops only its own schedule", async () => {
    const n = await setup();
    const lost = made({ name: "lost" });
    n.log.append([lost]);
    n.scheduler.set("a", every(1));
    n.time.advance(MIN);
    expect(slots(n)).toEqual([["a", at(T0) + MIN]]);
    expect(n.unusable).toEqual([lost.id]);
    expect(n.scheduler.list().find((s) => s.id === lost.id)?.nextAt).toBe(1000);
  });

  // biome-ignore format: compact table
  test.each<[string, (id: string, old: string) => LogEvent]>([
    ["another entity type", () => { const s = stamp(); return made({ name: "n" }, { ...s, entity_ref: { type: "approval", id: s.id } }); }],
    ["trust user", () => made({ name: "n" }, { trust: "user" })],
    ["trust untrusted", () => made({ name: "n" }, { trust: "untrusted" })],
    ["C-04 a looser data class", () => made({ name: "n" }, { data_class: "shareable" })],
    ["an extra key", () => made({ name: "n", [CANARY]: 1 })],
    ["no next_at", () => made({ name: "n", next_at: undefined })],
    ["an id other than the event's", () => made({ name: "n" }, {}, stamp().id)],
    ["a bad timing shape", () => made({ name: "n", timing: { every_minutes: 0 } })],
    ["an extra timing key", () => made({ name: "n", timing: { ...ZONE, [CANARY]: 1 } })],
    ["a fractional next_at", () => made({ name: "n", next_at: 1.5 })],
    ["a negative next_at", () => made({ name: "n", next_at: -1 })],
    ["a firing of an unknown schedule", () => fired(stamp().id, 1000, 2000)],
    ["a firing of a replaced schedule", (_id, old) => fired(old, 1000, 2000)],
    ["a firing before next_at", (id) => fired(id, 999, 2000)],
    ["a firing whose next_at is not later", (id) => fired(id, 1000, 1000)],
    ["a removal of a replaced schedule", (_id, old) => event("schedule.removed", {}, old)],
    ["a removal with a payload", (id) => event("schedule.removed", { [CANARY]: 1 }, id)],
    ["a firing with an extra key", (id) => fired(id, 1000, 2000, { [CANARY]: 1 })],
  ])("the projector refuses %s", async (_name, make) => {
    const n = await setup();
    const old = made({ timing: every(1) });
    const current = made();
    n.log.append([old, current]);
    const bad = make(current.id, old.id);
    refused(n, () => n.log.append([bad]), "schedule.invalid_event");
  });
});
