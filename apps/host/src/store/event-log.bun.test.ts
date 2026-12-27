import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { redact } from "@hn/log";
import { CORE_ENTITIES, type LogEvent } from "@hn/spec-schema";
import { createRng, FakeClock, makeDataset, makeEntity, type Rng, ulid } from "@hn/testkit";
import type { PlatformPort } from "../platform";
import { EventLog, openStore, type Projector, type Store, StoreError } from "./index";

const CANARY = `zzcanary${"q".repeat(8)}`;
const dirs: string[] = [];
const stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function tempPath(): string {
  const dir = mkdtempSync(join(tmpdir(), "hn-event-log-"));
  dirs.push(dir);
  return join(dir, "node.db");
}
const platform = (fill = 7): PlatformPort => ({
  databaseKey: async () => redact(new Uint8Array(32).fill(fill)),
});
async function setup(path = tempPath(), fill = 7) {
  const store = await openStore({ path, platform: platform(fill) });
  stores.push(store);
  return { store, log: new EventLog(store), path };
}

type Json = Record<string, unknown>;
type Type = keyof typeof CORE_ENTITIES;
type Extra = Partial<LogEvent>;
const clock = new FakeClock();
const rng = createRng("event-log");
const newId = () => ulid(rng, clock);
function ev(kind: string, id: string, payload: Json = {}, extra: Extra = {}): LogEvent {
  clock.advance(1000);
  return {
    id: newId(),
    clock: { physical: clock.now(), logical: 0, node: "node-test" },
    source: "test",
    kind,
    entity_ref: { type: kind.split(".")[0] as string, id },
    payload,
    provenance: { source: "testkit" },
    trust: "user",
    data_class: "pseudonymizable",
    ...extra,
  };
}
const ENVELOPE = ["id", "data_class", "trust", "provenance", "created_at", "updated_at"];
const fields = (row: Json): Json =>
  Object.fromEntries(Object.entries(row).filter(([k]) => !ENVELOPE.includes(k)));
const sample = (type: Type, seed: string | number = 1) => fields(makeEntity(type, { seed }));
const task = (over: Json = {}): Json => ({ ...sample("task"), status: "todo", ...over });

const events = (s: Store): LogEvent[] =>
  s.all("SELECT body FROM event ORDER BY seq").map((r) => JSON.parse(String(r.body)));
function row(s: Store, type: string, id: string): Json | undefined {
  const found = s.get("SELECT body FROM entity WHERE type = ? AND id = ?", type, id);
  return found?.body ? JSON.parse(String(found.body)) : undefined;
}
const nested = (depth: number): Json => JSON.parse(`${'{"a":'.repeat(depth)}1${"}".repeat(depth)}`);
const snapshot = (s: Store, log: EventLog) => ({ events: events(s), hash: log.stateHash() });
const reversed = (v: unknown): unknown => {
  if (Array.isArray(v)) return v.map(reversed);
  if (typeof v !== "object" || v === null) return v;
  return Object.fromEntries(
    Object.entries(v)
      .reverse()
      .map(([k, x]) => [k, reversed(x)]),
  );
};
function refused(fn: () => unknown, code: string) {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(StoreError);
    const e = error as StoreError;
    expect(e.code as string).toBe(code);
    const text = [e.message, e.stack, JSON.stringify(e), String(e.cause)].join("\n");
    expect(text).not.toContain(CANARY);
    return;
  }
  throw new Error(`expected ${code}`);
}

describe("append-only log", () => {
  test("keeps arrival order and ignores a repeat in any key order", async () => {
    const { store, log } = await setup();
    const older = ev("task.created", newId(), task());
    const newer = ev("task.created", newId(), task());
    expect(log.append([newer, newer])).toBe(1);
    expect(log.append([older])).toBe(1);
    expect(events(store)).toEqual([newer, older]);
    const before = snapshot(store, log);
    expect(log.append([older, reversed(newer) as LogEvent])).toBe(0);
    expect(snapshot(store, log)).toEqual(before);
    const fresh = ev("task.created", newId(), task());
    const changed = { ...older, source: CANARY };
    refused(() => log.append([fresh, changed]), "store.event_conflict");
    refused(() => log.append([fresh, { ...fresh, source: CANARY }]), "store.event_conflict");
    expect(snapshot(store, log)).toEqual(before);
  });

  test.each([0, -1, 2 ** 53])("an explicit seq of %d is refused", async (seq) => {
    const { store, log } = await setup();
    const sql = "INSERT INTO event (seq, id, body) VALUES (?, ?, '{}')";
    expect(() => store.run(sql, seq, newId())).toThrow(StoreError);
    expect(log.append([ev("task.created", newId(), task())])).toBe(1);
  });

  test("C-01 UPDATE, DELETE, REPLACE and upsert fail on the log, also after reopening", async () => {
    let { store, log, path } = await setup();
    const first = ev("task.created", newId(), task());
    log.append([first]);
    const statements: [string, ...string[]][] = [
      ["UPDATE event SET body = '{}'"],
      ["UPDATE event SET body = '{}' WHERE id = ?", first.id],
      ["DELETE FROM event"],
      ["DELETE FROM event WHERE id = ?", first.id],
      ["INSERT OR REPLACE INTO event (seq, id, body) VALUES (1, ?, '{}')", newId()],
      ["INSERT OR REPLACE INTO event (id, body) VALUES (?, '{}')", first.id],
      [
        "INSERT INTO event (id, body) VALUES (?, '{}') ON CONFLICT(id) DO UPDATE SET body = '{}'",
        first.id,
      ],
    ];
    for (const reopen of [false, true]) {
      if (reopen) {
        store.close();
        ({ store, log } = await setup(path));
      }
      for (const [sql, ...params] of statements) {
        expect(() => store.run(sql, ...params)).toThrow(StoreError);
        expect(events(store)).toEqual([first]);
      }
    }
  });

  test("a refused event leaves nothing of its batch behind", async () => {
    const { store, log } = await setup();
    const empty = log.stateHash();
    const batch = [ev("task.created", newId(), task()), ev("task.updated", newId(), task())];
    refused(() => log.append(batch), "store.event_refused");
    expect(events(store)).toEqual([]);
    expect(store.all("SELECT id FROM entity")).toEqual([]);
    expect(log.stateHash()).toBe(empty);
  });

  const cyclic: Json = { [CANARY]: CANARY };
  cyclic.self = cyclic;
  test.each<[string, Json]>([
    ["no trust", { trust: undefined }],
    ["a bad id", { id: CANARY }],
    ["an extra field", { [CANARY]: CANARY }],
    ["a bigint", { payload: { [CANARY]: 1n } }],
    ["NaN", { payload: { [CANARY]: Number.NaN } }],
    ["a function", { payload: { [CANARY]: () => 1 } }],
    ["a cycle", { payload: cyclic }],
    ["a __proto__ key", { payload: JSON.parse(`{"__proto__":{"${CANARY}":1}}`) }],
    ["a nested __proto__ key", { payload: { metrics: JSON.parse('{"__proto__":1}') } }],
    ["100 levels", { payload: nested(100) }],
    ["20,000 levels", { payload: nested(20_000) }],
    ["more than 256 KiB", { payload: { title: CANARY.repeat(20_000) } }],
    ["an unknown type", { kind: "widget.created", payload: { [CANARY]: CANARY } }],
    ["an unknown verb", { kind: "task.renamed", payload: { [CANARY]: CANARY } }],
  ])(
    "C-21 an event with %s is invalid and the error has none of its content",
    async (_name, over) => {
      const { store, log } = await setup();
      const bad = { ...ev("task.created", newId(), task()), ...over } as LogEvent;
      refused(() => log.append([bad]), "store.invalid_event");
      expect(events(store)).toEqual([]);
    },
  );
});

describe("tryOut", () => {
  test("throws what append would throw, and never changes anything", async () => {
    const { store, log } = await setup();
    const id = newId();
    const first = ev("task.created", id, task({ status: "done" }));
    log.append([first]);
    const before = snapshot(store, log);
    const tryOut = (events: LogEvent[]) =>
      (log as unknown as { tryOut: (e: LogEvent[]) => unknown }).tryOut(events);
    const good = [ev("task.created", newId(), task()), ev("task.deleted", id)];
    tryOut(good);
    expect(snapshot(store, log)).toEqual(before);
    const bad: [LogEvent, string][] = [
      [ev("task.updated", id, { status: "todo" }), "store.event_refused"],
      [{ ...first, source: CANARY }, "store.event_conflict"],
      [ev("widget.created", newId(), {}), "store.invalid_event"],
    ];
    for (const [event, code] of bad) {
      refused(() => tryOut([...good, event]), code);
      expect(snapshot(store, log)).toEqual(before);
    }
    expect(log.append(good)).toBe(2);
  });
});

describe("entity events", () => {
  test("create, update and delete project the row", async () => {
    const { store, log } = await setup();
    const id = newId();
    const created = ev("task.created", id, task({ priority: 1 }), { trust: "system" });
    log.append([created]);
    const at = new Date(created.clock.physical).toISOString();
    const expected = {
      ...task({ priority: 1 }),
      id,
      data_class: "pseudonymizable",
      trust: "system",
      provenance: created.provenance,
      created_at: at,
      updated_at: at,
    };
    expect(row(store, "task", id)).toEqual(expected);
    const updated = ev(
      "task.updated",
      id,
      { title: "Call the bank", priority: null },
      {
        provenance: { source: "other" },
        trust: "system",
      },
    );
    log.append([updated]);
    const { priority: _, ...rest } = expected as Json;
    const updated_at = new Date(updated.clock.physical).toISOString();
    expect(row(store, "task", id)).toEqual({ ...rest, title: "Call the bank", updated_at });
    log.append([ev("task.deleted", id)]);
    expect(row(store, "task", id)).toBeUndefined();
  });

  type Bad = [string, (id: string) => LogEvent];
  test.each<Bad>([
    ["a second create", (id) => ev("task.created", id, task())],
    ["an update of a missing row", () => ev("task.updated", newId(), { title: CANARY })],
    ["a delete of a missing row", () => ev("task.deleted", newId())],
    ["a delete with a payload", (id) => ev("task.deleted", id, { [CANARY]: CANARY })],
    [
      "a mismatched ref type",
      (id) => ev("task.updated", id, {}, { entity_ref: { type: "goal", id } }),
    ],
    ...ENVELOPE.flatMap((key): Bad[] => [
      [`${key} in a create`, () => ev("task.created", newId(), task({ [key]: CANARY }))],
      [`${key} in an update`, (id) => ev("task.updated", id, { [key]: CANARY })],
    ]),
    ["an unknown field", (id) => ev("task.updated", id, { [CANARY]: CANARY })],
    ["a wrong value", (id) => ev("task.updated", id, { priority: CANARY })],
    ["a removed required field", (id) => ev("task.updated", id, { title: null })],
    ["a missing required field", () => ev("task.created", newId(), { title: CANARY })],
    [
      "a shareable transaction",
      () => ev("transaction.created", newId(), sample("transaction"), { data_class: "shareable" }),
    ],
  ])("refuses %s", async (_name, bad) => {
    const { store, log } = await setup();
    const id = newId();
    log.append([ev("task.created", id, task())]);
    const before = snapshot(store, log);
    refused(() => log.append([bad(id)]), "store.event_refused");
    expect(snapshot(store, log)).toEqual(before);
  });

  test.each<[keyof LogEvent & ("data_class" | "trust"), string, string, string]>([
    ["data_class", "shareable", "local_only", "local_only"],
    ["data_class", "local_only", "shareable", "local_only"],
    ["data_class", "pseudonymizable", "shareable", "pseudonymizable"],
    ["data_class", "shareable", "pseudonymizable", "pseudonymizable"],
    ["trust", "user", "untrusted", "untrusted"],
    ["trust", "untrusted", "user", "untrusted"],
    ["trust", "user", "system", "system"],
    ["trust", "system", "user", "system"],
  ])("C-04 %s: a %s row updated by a %s event is %s", async (key, from, by, result) => {
    const { store, log } = await setup();
    const id = newId();
    log.append([ev("task.created", id, task(), { [key]: from })]);
    log.append([ev("task.updated", id, { title: "Changed" }, { [key]: by })]);
    expect(row(store, "task", id)?.[key]).toBe(result);
  });

  test("C-04 a deleted id is never used again, so a row cannot come back looser", async () => {
    const { store, log } = await setup();
    const id = newId();
    const strict: Extra = { data_class: "local_only", trust: "untrusted" };
    log.append([ev("task.created", id, task(), strict), ev("task.deleted", id)]);
    const before = snapshot(store, log);
    for (const [verb, payload] of [
      ["created", task()],
      ["updated", { title: "Back" }],
      ["deleted", {}],
    ] as const) {
      refused(() => log.append([ev(`task.${verb}`, id, payload)]), "store.event_refused");
    }
    expect(snapshot(store, log)).toEqual(before);
    expect(log.replay()).toBe(before.hash);
  });

  test("a row cannot grow past 256 KiB through small updates", async () => {
    const { log } = await setup();
    const metrics = Object.fromEntries(Array.from({ length: 4000 }, () => [newId(), 1]));
    const post = newId();
    const draft = "\u20ac".repeat(60_000);
    log.append([ev("post.created", post, { ...sample("post"), draft })]);
    refused(() => log.append([ev("post.updated", post, { metrics })]), "store.event_refused");
  });

  const STATUSES = ["todo", "in_progress", "done", "cancelled"];
  const FORWARD = ["todo>in_progress", "todo>done", "todo>cancelled"].concat(
    ["in_progress>done", "in_progress>cancelled"],
    STATUSES.map((s) => `${s}>${s}`),
  );
  test.each(STATUSES.flatMap((a) => STATUSES.map((b) => [a, b] as const)))(
    "task status %s to %s",
    async (from, to) => {
      const { store, log } = await setup();
      const id = newId();
      log.append([ev("task.created", id, task({ status: from }))]);
      const update = () => log.append([ev("task.updated", id, { status: to })]);
      if (FORWARD.includes(`${from}>${to}`)) update();
      else refused(update, "store.event_refused");
      expect(row(store, "task", id)?.status).toBe(FORWARD.includes(`${from}>${to}`) ? to : from);
    },
  );
});

describe("state hash and replay", () => {
  test("depends on the events only, not on the database or payload key order", async () => {
    const a = await setup();
    const b = await setup(tempPath(), 8);
    const empty = a.log.stateHash();
    expect(empty).toMatch(/^[0-9a-f]{64}$/);
    expect(b.log.stateHash()).toBe(empty);
    expect(a.log.replay()).toBe(empty);
    const batch = [
      ev("task.created", newId(), task()),
      ev("trip.created", newId(), sample("trip")),
    ];
    a.log.append(batch);
    b.log.append(batch.map((e) => reversed(e) as LogEvent));
    expect(a.log.stateHash()).not.toBe(empty);
    expect(b.log.stateHash()).toBe(a.log.stateHash());
  });

  test.each([
    "UPDATE entity SET body = '{}'",
    "UPDATE entity SET id = id || 'x'",
    "DELETE FROM entity",
    "INSERT INTO entity (type, id, body) VALUES ('task', 'extra', '{}')",
  ])("replay repairs a direct edit: %s", async (sql) => {
    const { store, log } = await setup();
    log.append([ev("task.created", newId(), task())]);
    const hash = log.stateHash();
    store.run(sql);
    expect(log.stateHash()).not.toBe(hash);
    expect(log.replay()).toBe(hash);
    expect(log.stateHash()).toBe(hash);
  });

  test("the hash covers every row, also past the first page", async () => {
    const { store, log } = await setup();
    log.append(Array.from({ length: 201 }, () => ev("task.created", newId(), task())));
    const hash = log.stateHash();
    for (const offset of [0, 99, 100, 199, 200]) {
      const at = "(SELECT id FROM entity ORDER BY id LIMIT 1 OFFSET ?)";
      store.run(`UPDATE entity SET body = body || ' ' WHERE id = ${at}`, offset);
      expect(log.stateHash()).not.toBe(hash);
      store.run(`UPDATE entity SET body = rtrim(body) WHERE id = ${at}`, offset);
      expect(log.stateHash()).toBe(hash);
    }
  });

  test("a custom projector gets its events, and its table is hashed and replayed", async () => {
    const { store } = await setup();
    store.run("CREATE TABLE widget (id TEXT PRIMARY KEY, name TEXT)");
    const seen: string[] = [];
    const projector: Projector = {
      tables: [{ name: "widget", columns: ["id", "name"], key: ["id"] }],
      handles: (kind) => kind === "widget.created",
      apply(s, e) {
        seen.push(e.id);
        s.run("INSERT INTO widget VALUES (?, ?)", e.entity_ref.id, String(e.payload.name));
      },
    };
    const log = new EventLog(store, [projector]);
    const empty = log.stateHash();
    const event = ev("widget.created", newId(), { name: "lamp" });
    expect(log.append([event])).toBe(1);
    expect(seen).toEqual([event.id]);
    const hash = log.stateHash();
    expect(hash).not.toBe(empty);
    store.run("UPDATE widget SET name = 'desk'");
    expect(log.stateHash()).not.toBe(hash);
    expect(log.replay()).toBe(hash);
    expect(seen).toEqual([event.id, event.id]);
  });
});

/** A random valid history over every core type, starting from a testkit dataset. */
function history(seed: number, steps: number): LogEvent[] {
  const random: Rng = createRng(seed);
  const time = new FakeClock();
  const out: LogEvent[] = [];
  const live: { type: Type; id: string; row: Json }[] = [];
  const emit = (type: Type, verb: string, id: string, payload: Json) => {
    time.advance(random.int(1, 5000));
    const localOnly = type === "document" || type === "transaction";
    out.push({
      ...ev(`${type}.${verb}`, id, payload),
      id: ulid(random, time),
      clock: { physical: time.now(), logical: 0, node: "node-test" },
      data_class: localOnly ? "local_only" : random.pick(["shareable", "pseudonymizable"]),
      trust: random.pick(["user", "system", "untrusted"]),
    });
  };
  const create = (type: Type, row: Json) => {
    const id = ulid(random, time);
    live.push({ type, id, row });
    emit(type, "created", id, { ...row });
  };
  for (const [type, rows] of Object.entries(makeDataset(seed))) {
    for (const r of rows) create(type as Type, fields(r));
  }
  const types = Object.keys(CORE_ENTITIES) as Type[];
  while (out.length < steps) {
    const roll = random.next();
    if (roll < 0.25 || live.length === 0) {
      const type = random.pick(types);
      create(type, sample(type, `${seed}-${out.length}`));
      continue;
    }
    const at = random.int(0, live.length - 1);
    const target = live[at] as (typeof live)[number];
    if (roll < 0.4) {
      live.splice(at, 1);
      emit(target.type, "deleted", target.id, {});
      continue;
    }
    const next = sample(target.type, `${seed}-${out.length}`);
    const key = random.pick(Object.keys(next).filter((k) => k !== "status"));
    const patch: Json = { [key]: next[key] };
    const shape: Record<string, { safeParse(v: unknown): { success: boolean } }> =
      CORE_ENTITIES[target.type].shape;
    const optional = Object.keys(target.row).filter((k) => shape[k]?.safeParse(undefined).success);
    if (optional.length > 0 && random.next() < 0.3) patch[random.pick(optional)] = null;
    if (target.row.status === "todo") patch.status = random.pick(["todo", "in_progress"]);
    if (target.row.status === "in_progress") patch.status = random.pick(["in_progress", "done"]);
    Object.assign(target.row, patch);
    for (const [k, v] of Object.entries(patch)) if (v === null) delete target.row[k];
    emit(target.type, "updated", target.id, patch);
  }
  return out;
}

async function replays(seed: number, steps: number, reopen = false) {
  let { store, log, path } = await setup();
  const all = history(seed, steps);
  const random = createRng(seed).fork("batches");
  for (let i = 0; i < all.length; ) {
    const size = random.int(1, 40);
    const batch = all.slice(i, i + size);
    expect(log.append(batch)).toBe(batch.length);
    i += size;
  }
  const hash = log.stateHash();
  if (reopen) {
    store.close();
    ({ store, log } = await setup(path));
    expect(log.stateHash()).toBe(hash);
  }
  expect(log.replay()).toBe(hash);
  const logged = events(store);
  expect(logged).toEqual(all);
  const other = await setup(tempPath(), 8);
  other.log.append(logged);
  expect(other.log.stateHash()).toBe(hash);
}

describe("replay property", () => {
  test("P1-GATE-01 replaying a random log from empty gives the same state hash", async () => {
    for (let seed = 0; seed < 20; seed++) await replays(seed, 60);
  }, 60_000); // A slow Windows runner took 17 s.

  test("P1-GATE-01 a log longer than one replay page", () => replays(100, 1300), 60_000);

  test("P1-GATE-01 a log that survives close and reopen", () => replays(101, 80, true));
});
