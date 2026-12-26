/** The read tools, `query` and `get_entity`, through the real Dispatch, so that mark and trust are real. */
import { describe, expect, test } from "bun:test";
import type { DataClass, LogEvent, ModelRouting } from "@hn/spec-schema";
import { createRng, makeEntity, type Rng, readRepoFile } from "@hn/testkit";
import { type Json, newId, RUN, scope, setup, stamp } from "../../harness/dispatch/setup.bun.test";
import { Memory, memoryProjector } from "../../harness/memory/index";
import { runProjector, Sessions } from "../../harness/sessions/index";
import { nodeTools } from "./index";

type Type = Parameters<typeof makeEntity>[0];
const TOOLS = ["memory", "query", "get_entity", "run_subagent"];
const ENVELOPE = ["id", "data_class", "trust", "provenance", "created_at", "updated_at"];
/** The RUN routing caps the main agent at pseudonymizable. This one lets the clearance alone decide. */
const routing = RUN.routing as ModelRouting;
const LOCAL = {
  ...routing,
  jobs: { main_agent: { ...routing.jobs.main_agent, tier: "local", maxDataClass: "local_only" } },
} as ModelRouting;

/** A subagent that may see less than a run at local_only. */
const clerk = {
  tier: "local" as const,
  scope: scope({ tools: ["query", "get_entity"], dataClearance: "pseudonymizable" }),
};

/** A hostd whose only tools are the real node tools, and one trusted run that reads at `limit`. */
async function reader(limit: DataClass = "local_only", route = LOCAL) {
  let memory!: Memory;
  const n = await setup(
    { egress: { routing: route } },
    {
      projectors: [memoryProjector, runProjector],
      dispatch: (all, on) => {
        memory = new Memory({ ...on, stamp });
        const tools = nodeTools({ memory, store: on.store, agent: () => clerk });
        return new Sessions({ ...on, stamp, dispatch: { ...all, tools } }).dispatch;
      },
    },
  );
  n.agent("clerk", "You are a synthetic clerk.");
  const open = async (clearance = limit) => {
    const granted = { tools: TOOLS, dataClearance: clearance };
    const { wire, handle, runId, params } = await n.running(granted, {
      tier: "local",
      briefTrusted: true,
    });
    const query = (args: Json) => wire.call(handle, "query", args);
    const get = (type: string, id: string) => wire.call(handle, "get_entity", { type, id });
    const record = () => n.dispatch.record(runId);
    return { wire, handle, runId, params, query, get, record };
  };
  return { ...n, ...(await open()), open };
}
type Reader = Awaited<ReturnType<typeof reader>>;

/** A fixed ULID, so that a larger `k` is a newer id whatever the order of the inserts. */
const id = (k: number) => `01${String(k).padStart(24, "0")}`;
function append(n: Reader, verb: string, type: Type, k: number, payload: Json, extra: Json = {}) {
  const at = Date.parse("2026-03-01T00:00:00Z") + k * 1000;
  const event = {
    id: newId(),
    clock: { physical: at, logical: 0, node: "node-test" },
    source: "test",
    kind: `${type}.${verb}`,
    entity_ref: { type, id: id(k) },
    payload,
    provenance: { source: "testkit" },
    trust: "user",
    data_class: type === "transaction" || type === "document" ? "local_only" : "pseudonymizable",
    ...extra,
  };
  n.log.append([event as LogEvent]);
}
/** Creates a row from the factory's body; a field given as undefined is left out. */
function put(n: Reader, type: Type, k: number, over: Json = {}, extra: Json = {}) {
  const made = Object.entries({ ...makeEntity(type, { seed: "read" }), ...over });
  const kept = made.filter(([key, v]) => !ENVELOPE.includes(key) && v !== undefined);
  append(n, "created", type, k, Object.fromEntries(kept), extra);
  return id(k);
}
const stored = (n: Reader, type: Type, k: number): Json => {
  const row = n.store.get("SELECT body FROM entity WHERE type = ? AND id = ?", type, id(k));
  const { provenance: _, ...body } = JSON.parse(String(row?.body));
  return body;
};
const without = (row: Json, ...keys: string[]) =>
  Object.fromEntries(Object.entries(row).filter(([key]) => !keys.includes(key)));

/** The numbers of the records of a successful answer, in order. */
function keys(result: Json): number[] {
  expect(result).toMatchObject({ status: "ok" });
  return (result.content as { records: Json[] }).records.map((r) => Number(String(r.id).slice(2)));
}
const cursorOf = (result: Json) => (result.content as { cursor?: string }).cursor;
/** Every page of a query, joined. */
async function walk(n: Reader, args: Json) {
  const seen: number[] = [];
  let cursor: string | undefined;
  do {
    const result = await n.query({ ...args, ...(cursor && { cursor }) });
    seen.push(...keys(result));
    cursor = cursorOf(result);
  } while (cursor && seen.length <= 500);
  return seen;
}
const cond = (field: string, op: string, value: unknown) => ({ where: [{ field, op, value }] });
const NOT_FOUND = {
  status: "failed",
  code: "invalid_args",
  content: { error: "not_found" },
  taint: "shareable",
};

test.each([
  ["query", "query"],
  ["get_entity", "get-entity"],
])("C-14 %s reaches agentd as its spec in specs/dist says", async (name, spec) => {
  const { params } = await reader();
  const file = JSON.parse(readRepoFile(`specs/dist/tool-args-${spec}.schema.json`));
  const sent = (params.tools as Json[]).find((t) => t.name === name);
  expect(sent).toMatchObject({ name, description: file.description });
  const { properties } = (sent as { input_schema: { properties: Json } }).input_schema;
  expect(Object.keys(properties)).toEqual(Object.keys(file.properties));
  expect(JSON.stringify(sent)).not.toContain("x-hn-");
});

describe("records and classes", () => {
  test("get_entity and query give the stored fields without provenance", async () => {
    const n = await reader();
    put(n, "task", 1);
    const record = stored(n, "task", 1);
    const got = await n.get("task", id(1));
    expect(got).toEqual({ status: "ok", content: { record }, taint: "pseudonymizable" });
    const found = await n.query({ type: "task" });
    expect(found.content).toEqual({ records: [record] });
    expect(n.record()?.mark).toBe("pseudonymizable");
  });

  test.each<[DataClass, boolean]>([
    ["local_only", false],
    ["pseudonymizable", true],
    ["shareable", true],
  ])("C-04 at %s every answer has left_out: %p, whatever is stored", async (limit, says) => {
    const n = await reader(limit);
    const said = says ? { left_out: "above_clearance" } : {};
    expect((await n.query({ type: "post" })).content).toEqual({ records: [], ...said });
    put(n, "post", 1, {}, { data_class: "shareable" });
    const found = (await n.query({ type: "post" })).content as Json;
    const got = (await n.get("post", id(1))).content as Json;
    expect(keys({ status: "ok", content: found })).toEqual([1]);
    expect(without(found, "records")).toEqual(said);
    expect(without(got, "record")).toEqual(said);
  });

  test.each<[DataClass, Type, string[]]>([
    ["pseudonymizable", "trip", ["booking_reference"]],
    ["pseudonymizable", "person", ["handles"]],
    ["pseudonymizable", "place", ["coordinates"]],
    ["shareable", "task", ["created_at", "updated_at", "title", "status", "due", "priority"]],
  ])("C-04 at %s the hidden fields of a %s are left out", async (limit, type, hidden) => {
    const n = await reader(limit);
    const coordinates = { lat: 1.5, lon: 2.5 };
    const over = { trip: { booking_reference: "SYNTH-1" }, place: { coordinates } };
    const data_class = limit === "shareable" ? "shareable" : "pseudonymizable";
    put(n, type, 1, over[type as "trip"] ?? {}, { data_class });
    const all = stored(n, type, 1);
    for (const field of hidden.slice(0, 1)) expect(all).toHaveProperty(field);
    const expected = without(all, ...hidden, "effort_minutes", "origin");
    const got = await n.get(type, id(1));
    expect(got).toMatchObject({ status: "ok", taint: limit });
    expect((got.content as Json).record).toEqual(expected);
    expect(((await n.query({ type })).content as Json).records).toEqual([expected]);
  });

  test("C-04 the model's job caps a run whose clearance is higher", async () => {
    const n = await reader("local_only", routing);
    put(n, "trip", 1, { booking_reference: "SYNTH-1" });
    put(n, "transaction", 2);
    const got = await n.get("trip", id(1));
    expect(got).toMatchObject({ status: "ok", content: { left_out: "above_clearance" } });
    expect(JSON.stringify(got)).not.toContain("SYNTH-1");
    expect(await n.get("transaction", id(2))).toEqual(NOT_FOUND);
    expect(n.record()?.mark).toBe("pseudonymizable");
  });

  test("C-04 a subagent reads at its own clearance, also after a resume", async () => {
    const n = await reader();
    put(n, "trip", 1, { booking_reference: "SYNTH-1" });
    put(n, "transaction", 2);
    const brief = { agent: "clerk", brief: "Read the synthetic trip." };
    const call = { handle: n.handle, call_id: newId(), tool: "run_subagent", args: brief };
    n.wire.post("tool.call", call, 900);
    const started = await n.wire.hostRequest();
    n.wire.ack(started.id);
    const check = async (wire: Reader["wire"], handle: string) => {
      const trip = await wire.call(handle, "get_entity", { type: "trip", id: id(1) });
      expect(trip).toMatchObject({ status: "ok", content: { left_out: "above_clearance" } });
      expect(JSON.stringify(trip)).not.toContain("SYNTH-1");
      const hidden = { type: "transaction", id: id(2) };
      expect(await wire.call(handle, "get_entity", hidden)).toEqual(NOT_FOUND);
    };
    await check(n.wire, started.params.handle);
    // The main agent itself may see both.
    expect(JSON.stringify(await n.get("trip", id(1)))).toContain("SYNTH-1");

    const other = await n.open("pseudonymizable");
    const waits = { runId: other.runId, tool: "memory", risk: "draft" as const, args: {} };
    const asked = n.approvals.resolve({ outcome: "ask" }, waits);
    if (asked.outcome !== "interrupted") throw new Error("nothing to wait for");
    await other.wire.pause(other.handle);
    n.approvals.decide(asked.approvalId, "approved");
    const wire = n.connect();
    const { handle } = await wire.resume(other.runId, asked.approvalId);
    await check(wire, handle);
  });

  test("C-04 a hidden row is in no answer: records, order, limit and cursor", async () => {
    const n = await reader("pseudonymizable");
    put(n, "task", 1, { priority: 1 });
    put(n, "task", 2, { priority: 2 }, { data_class: "local_only" });
    const result = await n.query({ type: "task", limit: 1 });
    expect(keys(result)).toEqual([1]);
    expect(cursorOf(result)).toBeUndefined();
    const byPriority = { type: "task", order_by: { field: "priority", descending: true } };
    expect(await walk(n, byPriority)).toEqual([1]);
  });

  test("C-04 get_entity answers hidden, deleted and unknown ids the same", async () => {
    const n = await reader("pseudonymizable");
    put(n, "task", 1, {}, { data_class: "local_only", trust: "untrusted" });
    put(n, "task", 2, {}, { trust: "untrusted" });
    append(n, "deleted", "task", 2, {});
    put(n, "person", 3);
    for (const k of [1, 2, 9, 3]) expect(await n.get("task", id(k))).toEqual(NOT_FOUND);
    expect(keys(await n.query({ type: "task" }))).toEqual([]);
    expect(n.record()).toMatchObject({ mark: "shareable", untrusted: false });
  });

  test.each<[DataClass, Json]>([
    ["pseudonymizable", { type: "transaction", ...cond("amount", "gt", "0") }],
    ["pseudonymizable", { type: "transaction", ...cond("merchant", "contains", "a") }],
    ["pseudonymizable", { type: "transaction", order_by: { field: "amount" } }],
    ["pseudonymizable", { type: "trip", ...cond("booking_reference", "eq", "SYNTH-1") }],
    ["pseudonymizable", { type: "trip", order_by: { field: "booking_reference" } }],
    ["shareable", { type: "task", ...cond("created_at", "lt", "2027-01-01T00:00:00Z") }],
    ["shareable", { type: "task", order_by: { field: "title" } }],
  ])("C-04 at %s a hidden field cannot be asked about: %j", async (limit, args) => {
    const n = await reader(limit);
    const refused = { status: "failed", code: "invalid_args" };
    const content = { error: "above_clearance" };
    const empty = await n.query(args);
    expect(empty).toMatchObject({ ...refused, content });
    put(n, "transaction", 1);
    put(n, "trip", 2, { booking_reference: "SYNTH-1" });
    put(n, "task", 3, {}, { data_class: "shareable" });
    expect(await n.query(args)).toEqual(empty);
  });

  test("C-04 canary: nothing about a hidden value or row shows in any answer", async () => {
    const canary = `zzcanary${"q".repeat(8)}`;
    const probes = ["", "z", "zz", "zzc", "a", canary];
    const amounts = ["-9999999", "0", "1", "2", "9999999"];
    const asked: [string, Json][] = [
      ...["trip", "task", "transaction"].map((type): [string, Json] => ["query", { type }]),
      ["query", { type: "trip", ...cond("booking_reference", "eq", canary) }],
      ["query", { type: "trip", order_by: { field: "booking_reference" } }],
      ...probes.flatMap((p): [string, Json][] => [
        ["query", { type: "trip", ...cond("booking_reference", "contains", p) }],
        ["query", { type: "task", ...cond("title", "contains", p), limit: 1 }],
      ]),
      ...amounts.flatMap((a): [string, Json][] => [
        ["query", { type: "transaction", ...cond("amount", "lt", a), limit: 1 }],
        ["query", { type: "task", ...cond("priority", "lt", Number(a)), limit: 1 }],
      ]),
      ["query", { type: "task", order_by: { field: "title" }, limit: 2 }],
      ["query", { type: "task", order_by: { field: "priority", descending: true }, limit: 2 }],
      ["get_entity", { type: "task", id: id(5) }],
      ["get_entity", { type: "trip", id: id(1) }],
    ];
    const answers = async (secret?: { text: string; number: number; amount: string }) => {
      const n = await reader("pseudonymizable");
      put(n, "trip", 1, { booking_reference: secret?.text });
      put(n, "task", 2, { title: "synthetic alpha", priority: 1 });
      put(n, "task", 3, { title: "synthetic beta", priority: 3 });
      if (secret) {
        const hidden = { data_class: "local_only", trust: "untrusted" };
        put(n, "trip", 4, { booking_reference: secret.text }, hidden);
        put(n, "task", 5, { title: secret.text, priority: secret.number }, hidden);
        put(n, "transaction", 6, { amount: secret.amount, merchant: secret.text });
      }
      const results: Json[] = [];
      for (const [tool, args] of asked) {
        const result = await n.wire.call(n.handle, tool, args);
        // The cursor itself may differ from run to run; whether there is one may not.
        const content = result.content as Json | undefined;
        if (content?.cursor) content.cursor = "present";
        results.push(result);
      }
      const bytes = Buffer.concat(n.wire.received).toString("utf8") + JSON.stringify(results);
      expect(bytes).not.toContain(canary);
      expect(n.record()).toMatchObject({ mark: "pseudonymizable", untrusted: false });
      return results;
    };
    const high = await answers({ text: canary, number: 3, amount: "9999998.99" });
    const low = await answers({ text: "a", number: 0, amount: "-9999998.99" });
    const none = await answers();
    expect(keys(high[1] as Json)).toEqual([3, 2]);
    expect(high).toEqual(low);
    expect(high).toEqual(none);
  });
});

describe("taint and trust", () => {
  const amount = cond("amount", "gt", "0");
  test.each<[string, Json, DataClass]>([
    ["an empty store", { type: "task" }, "shareable"],
    ["a condition on a title", { type: "task", ...cond("title", "eq", "x") }, "pseudonymizable"],
    ["a condition on an amount", { type: "transaction", ...amount }, "local_only"],
    [
      "an order by a booking reference",
      { type: "trip", order_by: { field: "booking_reference" } },
      "local_only",
    ],
  ])("C-04 %s taints even when nothing matches", async (_name, args, taint) => {
    const n = await reader();
    expect(await n.query(args)).toMatchObject({ status: "ok", content: { records: [] }, taint });
    expect(n.record()?.mark).toBe(taint);
  });

  test.each<[string, Json, Json, DataClass]>([
    ["its fields", {}, {}, "pseudonymizable"],
    ["a local_only field", { booking_reference: "SYNTH-1" }, {}, "local_only"],
    ["a local_only row", {}, { data_class: "local_only" }, "local_only"],
  ])("C-04 a result takes the class of %s", async (_name, over, extra, taint) => {
    const n = await reader();
    put(n, "trip", 1, { booking_reference: undefined, ...over }, extra);
    expect(await n.get("trip", id(1))).toMatchObject({ status: "ok", taint });
    expect(await n.query({ type: "trip" })).toMatchObject({ status: "ok", taint });
    expect(n.record()?.mark).toBe(taint);
  });

  test("C-04 a visible row that does not match still counts for the taint", async () => {
    const n = await reader();
    put(n, "task", 1, {}, { data_class: "local_only" });
    const result = await n.query({ type: "task", ...cond("title", "eq", "no such title") });
    expect(result).toMatchObject({ content: { records: [] }, taint: "local_only" });
  });

  const note = { action: "write", text: "Synthetic note." };
  test.each(["query", "get_entity"])("C-19 %s of an untrusted record marks", async (tool) => {
    const n = await reader();
    put(n, "task", 1, {}, { trust: "untrusted" });
    const args = tool === "query" ? { type: "task" } : { type: "task", id: id(1) };
    expect(await n.wire.call(n.handle, tool, args)).toMatchObject({ status: "ok" });
    expect(n.record()?.untrusted).toBe(true);
    const written = await n.wire.call(n.handle, "memory", note);
    expect(written.content).toMatchObject({ state: "candidate" });
  });

  test("C-19 only untrusted records that are returned mark the run", async () => {
    const n = await reader("pseudonymizable");
    put(n, "task", 1, { priority: 1 }, { trust: "untrusted" });
    put(n, "task", 2, { priority: 2 }, { trust: "system" });
    put(n, "task", 3, { priority: 3 });
    put(n, "task", 4, { priority: 3 }, { trust: "untrusted", data_class: "local_only" });
    expect(keys(await n.query({ type: "task", ...cond("priority", "gte", 2) }))).toEqual([3, 2]);
    expect(keys(await n.query({ type: "task", limit: 2 }))).toEqual([3, 2]);
    expect(n.record()?.untrusted).toBe(false);
    const written = await n.wire.call(n.handle, "memory", note);
    expect(written.content).toMatchObject({ state: "active" });
    expect(keys(await n.query({ type: "task" }))).toEqual([3, 2, 1]);
    expect(n.record()?.untrusted).toBe(true);
  });
});

test.each<[string, string, Json]>([
  ["no type", "query", {}],
  ["an unknown type", "query", { type: "event" }],
  ["an unknown key", "query", { type: "task", sql: "1" }],
  ["SQL as a field", "query", { type: "task", ...cond("id = 1 OR 1=1", "eq", "x") }],
  ["__proto__ as a field", "query", { type: "task", ...cond("__proto__", "eq", "x") }],
  ["constructor as a field", "query", { type: "task", ...cond("constructor", "eq", "x") }],
  ["a host mark as a field", "query", { type: "task", ...cond("trust", "eq", "user") }],
  ["SQL as an op", "query", { type: "task", ...cond("title", "like", "%") }],
  ["SQL as an order", "query", { type: "task", order_by: { field: "title; --" } }],
  ["limit 201", "query", { type: "task", limit: 201 }],
  ["limit 0", "query", { type: "task", limit: 0 }],
  ["SQL as an id", "get_entity", { type: "task", id: "1 OR 1=1" }],
  ["no id", "get_entity", { type: "task" }],
])("invalid arguments: %s", async (_name, tool, args) => {
  const n = await reader();
  const result = await n.wire.call(n.handle, tool, args);
  expect(result).toEqual({ status: "failed", code: "invalid_args", taint: "shareable" });
});

describe("limits and cursors", () => {
  test("50 records by default, at most 200, and a cursor exactly when more remain", async () => {
    const n = await reader();
    for (let k = 1; k <= 50; k++) put(n, "task", k);
    const exact = await n.query({ type: "task" });
    expect(keys(exact)).toHaveLength(50);
    expect(cursorOf(exact)).toBeUndefined();
    for (let k = 51; k <= 205; k++) put(n, "task", k);
    const first = await n.query({ type: "task" });
    expect(keys(first)).toEqual(Array.from({ length: 50 }, (_, i) => 205 - i));
    expect(cursorOf(first)).toBeString();
    const most = await n.query({ type: "task", limit: 200 });
    expect(keys(most)).toHaveLength(200);
    const rest = await n.query({ type: "task", limit: 200, cursor: cursorOf(most) });
    expect(keys(rest)).toEqual([5, 4, 3, 2, 1]);
    expect(cursorOf(rest)).toBeUndefined();
  });

  const bytes = (result: Json) =>
    (result.content as { records: Json[] }).records.reduce(
      (sum, r) => sum + Buffer.byteLength(JSON.stringify(r)),
      0,
    );

  test("a page holds at most 64 KiB of records, counted in bytes", async () => {
    const n = await reader();
    for (let k = 1; k <= 5; k++) put(n, "post", k, { draft: "é".repeat(10_000) });
    const first = await n.query({ type: "post" });
    expect(keys(first)).toEqual([5, 4, 3]);
    expect(bytes(first)).toBeLessThanOrEqual(64 * 1024);
    expect(await walk(n, { type: "post" })).toEqual([5, 4, 3, 2, 1]);
  });

  test("a record over 64 KiB is a page of its own, and get_entity gives it", async () => {
    const n = await reader();
    put(n, "post", 1);
    put(n, "post", 2, { draft: "é".repeat(40_000) });
    const first = await n.query({ type: "post" });
    expect(keys(first)).toEqual([2]);
    expect(keys(await n.query({ type: "post", cursor: cursorOf(first) }))).toEqual([1]);
    expect(await n.get("post", id(2))).toMatchObject({ status: "ok" });
  });

  const ARGS = { type: "task", ...cond("priority", "gte", 1), order_by: { field: "priority" } };
  /** Six matching tasks with ties, one that does not match, and the cursor after the first two. */
  async function paged() {
    const n = await reader("pseudonymizable");
    for (const [i, priority] of [2, 1, 2, 3, 1, 2, 0].entries()) {
      put(n, "task", i + 1, { priority, title: `synthetic title ${i + 1}` });
    }
    put(n, "task", 8, { priority: 2 }, { data_class: "local_only" });
    const first = await n.query({ ...ARGS, limit: 2 });
    expect(keys(first)).toEqual([5, 2]);
    return { n, cursor: cursorOf(first) as string };
  }

  test("cursors visit each match once, in order, and the limit may change", async () => {
    const { n, cursor } = await paged();
    expect(await walk(n, { ...ARGS, limit: 2 })).toEqual([5, 2, 6, 3, 1, 4]);
    expect(keys(await n.query({ ...ARGS, limit: 3, cursor }))).toEqual([6, 3, 1]);
  });

  test("C-04 a cursor holds no value or id, and a hidden change leaves it good", async () => {
    const { n, cursor } = await paged();
    expect(cursor.length).toBeLessThanOrEqual(512);
    const readings = [cursor, Buffer.from(cursor, "base64url"), Buffer.from(cursor, "hex")];
    for (const text of readings.map(String)) {
      for (const part of ["synthetic", "priority", id(1).slice(0, 20)]) {
        expect(text).not.toContain(part);
      }
    }
    append(n, "updated", "task", 8, { priority: 1 });
    put(n, "task", 9, { priority: 1 }, { data_class: "local_only" });
    put(n, "task", 10, { priority: 0 });
    expect(keys(await n.query({ ...ARGS, limit: 2, cursor }))).toEqual([6, 3]);
  });

  const BAD = { status: "failed", code: "invalid_args", content: { error: "bad_cursor" } };
  const swap = (s: string, at: number) =>
    s.slice(0, at) + (s[at] === "A" ? "B" : "A") + s.slice(at + 1);
  test.each<[string, (cursor: string) => Json]>([
    ["altered at the start", (c) => ({ ...ARGS, cursor: swap(c, 0) })],
    ["altered in the middle", (c) => ({ ...ARGS, cursor: swap(c, c.length >> 1) })],
    ["made longer", (c) => ({ ...ARGS, cursor: `${c}A` })],
    ["cut short", (c) => ({ ...ARGS, cursor: c.slice(0, -2) })],
    ["invented", () => ({ ...ARGS, cursor: "2" })],
    ["of another type", (cursor) => ({ type: "goal", cursor })],
    ["with another where", (cursor) => ({ ...ARGS, ...cond("priority", "gte", 0), cursor })],
    ["without order_by", (cursor) => ({ ...without(ARGS, "order_by"), cursor })],
    [
      "in the other direction",
      (cursor) => ({ ...ARGS, order_by: { field: "priority", descending: true }, cursor }),
    ],
  ])("a cursor %s is refused", async (_name, args) => {
    const { n, cursor } = await paged();
    expect(await n.query(args(cursor))).toMatchObject(BAD);
  });

  test("C-04 a cursor that is refused because of a private record marks the run", async () => {
    const n = await reader();
    for (const k of [1, 2]) put(n, "task", k);
    const cursor = cursorOf(await n.query({ type: "task", limit: 1 }));
    expect(n.record()?.mark).toBe("pseudonymizable");
    put(n, "task", 3, {}, { data_class: "local_only" });
    expect(await n.query({ type: "task", cursor })).toMatchObject({ ...BAD, taint: "local_only" });
    expect(n.record()).toMatchObject({ mark: "local_only", untrusted: false });
  });

  test("a cursor of another run is refused", async () => {
    const { n, cursor } = await paged();
    const other = await n.open();
    expect(await other.query({ ...ARGS, cursor })).toMatchObject(BAD);
  });

  test.each<[string, (n: Reader) => void]>([
    ["a new match", (n) => put(n, "task", 9, { priority: 1 })],
    ["a deletion", (n) => append(n, "deleted", "task", 4, {})],
    ["a match that no longer matches", (n) => append(n, "updated", "task", 4, { priority: 0 })],
    ["a new order", (n) => append(n, "updated", "task", 4, { priority: 1 })],
  ])("a cursor is refused after %s", async (_name, change) => {
    const { n, cursor } = await paged();
    change(n);
    expect(await n.query({ ...ARGS, cursor })).toMatchObject(BAD);
  });
});

describe("comparison and order", () => {
  const BIG = "9".repeat(99);
  const DECIMALS = ["0.10", "0.1", "-0", "0", "-2", "-1.5", "1.5", "10", `${BIG}1`, `${BIG}2`];
  const at = (time: string) => `2026-03-02T${time}`;
  const TIMES = [
    at("09:00:00+01:00"),
    at("08:00:00Z"),
    at("08:00:00.0001Z"),
    at("08:00:00.0002Z"),
    undefined,
  ];
  const TITLES = ["École", "ÉCOLE", "ecole", "E\u0301cole"];
  const MARKS = ["100% done", "100 done", "a_b", "axb", "x*[y]", 'o\'clock "q"', "a\u0000b"];
  const NAMES = [["Ana Example", "Bo Test"], ["Cy Example"]];
  const ROWS = {
    title: ["task", TITLES],
    mark: ["task", MARKS],
    role: ["person", ["nurse", undefined, "Nurse"]],
    names: ["person", NAMES],
    due: ["task", TIMES],
    amount: ["transaction", DECIMALS],
    effort_minutes: ["task", [2, 10, 9]],
    fixed: ["calendar_event", [true, false]],
    place_ref: ["calendar_event", [7, 8].map((k) => ({ type: "place", id: id(k) }))],
  } satisfies Record<string, [Type, unknown[]]>;

  /** Row `i` of a list is record number `i + 1`. */
  async function filled(name: keyof typeof ROWS) {
    const n = await reader();
    const [type, values] = ROWS[name];
    const field = name === "mark" ? "title" : name;
    for (const [i, v] of values.entries()) put(n, type, i + 1, { [field]: v });
    return { n, type, field };
  }

  test.each<[keyof typeof ROWS, string, unknown, number[]]>([
    ["title", "eq", "école", [1, 2, 4]],
    ["title", "ne", "école", [3]],
    ["title", "contains", "E\u0301CO", [1, 2, 4]],
    ["mark", "contains", "%", [1]],
    ["mark", "contains", "_", [3]],
    ["mark", "contains", "*[", [5]],
    ["mark", "contains", "'", [6]],
    ["mark", "eq", "a\u0000b", [7]],
    ["mark", "eq", "a\u0000c", []],
    ["mark", "contains", "'; DROP TABLE entity; --", []],
    ["role", "ne", "NURSE", [2]],
    ["role", "contains", "", [1, 3]],
    ["names", "contains", "bo t", [1]],
    ["names", "contains", "example", [1, 2]],
    ["names", "contains", "Example Bo", []],
    ["due", "eq", at("08:00:00Z"), [1, 2]],
    ["due", "lt", at("08:00:00.0002Z"), [1, 2, 3]],
    ["due", "gt", at("08:00:00.0001Z"), [4]],
    ["due", "ne", at("08:00:00Z"), [3, 4, 5]],
    ["amount", "eq", "0.1", [1, 2]],
    ["amount", "eq", "0", [3, 4]],
    ["amount", "lt", "-1.5", [5]],
    ["amount", "gt", "1.5", [8, 9, 10]],
    ["amount", "eq", `${BIG}2`, [10]],
    ["effort_minutes", "gte", 9, [2, 3]],
    ["fixed", "eq", false, [2]],
    ["place_ref", "eq", id(7), [1]],
    ["place_ref", "ne", id(7), [2]],
  ])("%s %s %j", async (name, op, value, expected) => {
    const { n, type, field } = await filled(name);
    const found = keys(await n.query({ type, ...cond(field, op, value) }));
    expect(found).toEqual([...expected].reverse());
  });

  test.each<[keyof typeof ROWS, boolean, number[]]>([
    ["amount", false, [5, 6, 4, 3, 2, 1, 7, 8, 9, 10]],
    ["amount", true, [10, 9, 8, 7, 2, 1, 4, 3, 6, 5]],
    ["due", false, [2, 1, 3, 4, 5]],
    ["due", true, [4, 3, 2, 1, 5]],
    ["effort_minutes", false, [1, 3, 2]],
  ])("order_by %s, descending %p: ties newest first, missing last", async (name, desc, order) => {
    const { n, type, field } = await filled(name);
    const args = { type, order_by: { field, descending: desc }, limit: 3 };
    expect(await walk(n, args)).toEqual(order);
  });

  test("a value with very many zeros does not hold up hostd", async () => {
    const n = await reader();
    const zeros = "0".repeat(200_000);
    put(n, "transaction", 1, { amount: `0.${zeros}1` });
    put(n, "task", 2, { due: `2026-03-02T09:00:00.${zeros}1Z` });
    const before = performance.now();
    expect(keys(await n.query({ type: "transaction", ...cond("amount", "gt", "0") }))).toEqual([1]);
    const due = cond("due", "gt", "2026-03-02T09:00:00Z");
    expect(keys(await n.query({ type: "task", ...due }))).toEqual([2]);
    expect(performance.now() - before).toBeLessThan(2000);
  });

  const digits = (rng: Rng, max: number) =>
    Array.from({ length: rng.int(1, max) }, () => rng.pick(["0", "0", "1", "9"])).join("");
  const decimal = (rng: Rng) => {
    const whole = digits(rng, rng.pick([1, 2, 30])).replace(/^0+(?=\d)/, "");
    const part = rng.pick([0, 1, 3, 30]);
    return `${rng.pick(["", "-"])}${whole}${part ? `.${digits(rng, part)}` : ""}`;
  };
  const exactDecimal = (text: string) => {
    const [whole, part = ""] = text.replace("-", "").split(".");
    const size = BigInt(`${whole}${part.padEnd(40, "0")}`);
    return text.startsWith("-") ? -size : size;
  };
  const time = (rng: Rng) => {
    const fraction = rng.pick(["", `.${digits(rng, 3)}`, `.${digits(rng, 12)}`]);
    const zone = rng.pick(["Z", "+01:00", "-01:00", "+00:30"]);
    return `2026-03-02T0${rng.int(7, 9)}:${rng.pick(["00", "30"])}:00${fraction}${zone}`;
  };
  /** Picoseconds. */
  const exactTime = (text: string) => {
    const [, base, fraction = "", zone] = /^(.{19})(?:\.(\d+))?(.+)$/.exec(text) ?? [];
    return BigInt(Date.parse(`${base}${zone}`)) * 1_000_000_000n + BigInt(fraction.padEnd(12, "0"));
  };

  test.each<[Type, string, (rng: Rng) => string, (text: string) => bigint]>([
    ["transaction", "amount", decimal, exactDecimal],
    ["task", "due", time, exactTime],
  ])("property: %s.%s filters and orders exactly", async (type, field, make, exact) => {
    const n = await reader();
    const rng = createRng(field);
    const values = Array.from({ length: 60 }, () => make(rng));
    for (const [i, v] of values.entries()) put(n, type, i + 1, { [field]: v });
    const sorted = values
      .map((v, i) => ({ k: i + 1, v: exact(v) }))
      .sort((a, b) => (a.v === b.v ? b.k - a.k : a.v < b.v ? -1 : 1));
    const order_by = { field };
    expect(await walk(n, { type, order_by, limit: 7 })).toEqual(sorted.map((r) => r.k));
    for (const pivot of [...values.slice(0, 5), make(rng)]) {
      const p = exact(pivot);
      const tests = { lt: (v: bigint) => v < p, eq: (v: bigint) => v === p };
      for (const [op, holds] of Object.entries({ ...tests, gt: (v: bigint) => v > p })) {
        const args = { type, order_by, limit: 200, ...cond(field, op, pivot) };
        const expected = sorted.filter((r) => holds(r.v)).map((r) => r.k);
        expect(keys(await n.query(args))).toEqual(expected);
      }
    }
  });
});

test("property: no field name or value from the model becomes SQL", async () => {
  const n = await reader();
  for (let k = 1; k <= 3; k++) put(n, "task", k);
  const seen: string[] = [];
  const all = n.store.all.bind(n.store);
  // `get` and `run` go through `all`.
  n.store.all = (sql, ...params) => {
    seen.push(sql);
    return all(sql, ...params);
  };
  const table = () => all("SELECT type, id, body FROM entity ORDER BY type, id");
  const before = table();
  const benign = { type: "task", ...cond("title", "eq", "x"), order_by: { field: "title" } };
  expect(await n.query(benign)).toMatchObject({ status: "ok" });
  expect(await n.get("task", id(1))).toMatchObject({ status: "ok" });
  const fixed = new Set(seen);
  expect(seen.filter((sql) => /\bentity\b/.test(sql)).length).toBeGreaterThan(0);
  expect(fixed.size).toBeLessThanOrEqual(10);

  const rng = createRng("sql");
  const bits = [
    "'",
    '"',
    "`",
    ";",
    "--",
    "/*",
    " OR 1=1",
    ")",
    "\\",
    "\u0000",
    "%",
    "?1",
    ":x",
    "é",
  ];
  const hostile = () =>
    `${rng.pick(bits)}zzsql${Array.from({ length: rng.int(0, 5) }, () => rng.pick(bits)).join("")}`;
  for (let i = 0; i < 60; i++) {
    const text = hostile();
    const results = [
      await n.query({ type: "task", ...cond("title", rng.pick(["eq", "ne", "contains"]), text) }),
      await n.query({ type: "task", ...cond(text.slice(0, 64), "eq", text) }),
      await n.query({ type: "task", order_by: { field: text.slice(0, 64) } }),
      await n.query({ type: "task", cursor: text }),
      await n.get("task", text),
    ];
    expect(results.map((r) => r.status)).toEqual(["ok", "failed", "failed", "failed", "failed"]);
  }
  expect(seen.filter((sql) => !fixed.has(sql) || sql.includes("zzsql"))).toEqual([]);
  expect(table()).toEqual(before);
});
