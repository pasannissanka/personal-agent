/** The tool `propose` (ADR-0051), through the real Dispatch, Approvals, store and EventLog. */
import { describe, expect, test } from "bun:test";
import type { DataClass, LogEvent, ModelRouting } from "@hn/spec-schema";
import { createRng, readRepoFile } from "@hn/testkit";
import { type Json, RUN, setup, stamp } from "../../harness/dispatch/setup.bun.test";
import { Memory, memoryProjector } from "../../harness/memory/index";
import { runProjector, Sessions } from "../../harness/sessions/index";
import type { Store } from "../../store/index";
import { nodeTools } from "./index";

const TOOLS = ["memory", "query", "propose"];
const routing = RUN.routing as ModelRouting;
const LOCAL = {
  ...routing,
  jobs: { main_agent: { ...routing.jobs.main_agent, tier: "local", maxDataClass: "local_only" } },
} as ModelRouting;

/** A hostd with the real node tools. `store` is that of an earlier hostd. */
async function boot(store?: Store) {
  // Not a static import, so that each test fails on its own while the module is missing.
  const { Proposals } = await import("../../harness/proposals/index");
  let sessions!: Sessions;
  let plain!: ReturnType<typeof nodeTools>;
  const n = await setup(
    { egress: { routing: LOCAL } },
    {
      ...(store && { store }),
      projectors: [memoryProjector, runProjector],
      dispatch: (all, on) => {
        const memory = new Memory({ ...on, stamp });
        const node = { memory, store: on.store, agent: () => undefined };
        const tools = nodeTools({ ...node, proposals: new Proposals({ ...on, stamp }) });
        plain = nodeTools(node);
        sessions = new Sessions({ ...on, stamp, dispatch: { ...all, tools } });
        return sessions.dispatch;
      },
    },
  );
  const open = async (limit: DataClass = "local_only") => {
    const granted = { tools: TOOLS, dataClearance: limit };
    const { wire, handle, runId, params } = await n.running(granted, {
      tier: "local",
      briefTrusted: true,
    });
    const propose = (args: Json, approval?: string) => wire.call(handle, "propose", args, approval);
    const query = (args: Json) => wire.call(handle, "query", args);
    /** Asks, which must stop for the user, and gives the approval. */
    const ask = async (args: Json) => {
      const result = await propose(args);
      expect(result).toMatchObject({ status: "interrupted" });
      return result.approval_id as string;
    };
    const yes = async (args: Json) => {
      const approval = await ask(args);
      n.approvals.decide(approval, "approved");
      return propose(args, approval);
    };
    const record = () => n.dispatch.record(runId);
    return { wire, handle, runId, params, propose, query, ask, yes, record };
  };
  const records = () => n.store.all("SELECT type, id, body FROM entity ORDER BY type, id");
  /** The table and the entity events: what a refused Proposal leaves alone. */
  const snapshot = () => ({
    records: records(),
    events: n.store
      .all("SELECT body FROM event ORDER BY seq")
      .map((row) => JSON.parse(String(row.body)) as LogEvent)
      .filter((e) => !/^(approval|run|memory|registry_object)\./.test(e.kind)),
  });
  const read = (type: string, key: string): Json | undefined => {
    const row = n.store.get("SELECT body FROM entity WHERE type = ? AND id = ?", type, key);
    return row?.body ? JSON.parse(String(row.body)) : undefined;
  };
  return { ...n, sessions, plain, open, records, snapshot, read };
}
type Node = Awaited<ReturnType<typeof boot>>;
async function node(limit?: DataClass) {
  const n = await boot();
  return { ...n, ...(await n.open(limit)) };
}

const id = (k: number) => `01${String(k).padStart(24, "0")}`;
const at = "2026-03-02T09:00:00+01:00";
const BODY: Record<string, Json> = {
  task: { kind: "task", title: "Synthetic task", status: "todo" },
  goal: { kind: "health", target: "walk", value: 1, unit: "km", measured_at: at },
  person: { kind: "person", names: ["Ana Example"], handles: [] },
  place: { label: "Synthetic gym", kind: "gym" },
  calendar_event: { kind: "shift", title: "Early shift", fixed: true, start: at, participants: [] },
  document: { kind: "document", body_ref: "blob:synthetic", authored_at: at, participants: [] },
  transaction: { kind: "transaction", amount: "-12.50", currency: "EUR", start: at },
  trip: { kind: "booking", legs: [], start: at },
};
function append(n: Node, verb: string, type: string, k: number, payload: Json, extra: Json = {}) {
  const event = {
    ...stamp(),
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
function put(n: Node, type: string, k: number, over: Json = {}, extra: Json = {}) {
  append(n, "created", type, k, { ...BODY[type], ...over }, extra);
  return id(k);
}

const why = { reason: "Synthetic reason." };
const create = (type: string, over: Json = {}, based_on: string[] = []) => ({
  op: "create",
  type,
  fields: { ...BODY[type], ...over },
  ...why,
  based_on,
});
const update = (type: string, k: number, fields: Json, based_on: string[] = []) => ({
  op: "update",
  type,
  id: id(k),
  fields,
  ...why,
  based_on,
});
const remove = (type: string, k: number) => ({
  op: "delete",
  type,
  id: id(k),
  ...why,
  based_on: [],
});
const prop = (...changes: Json[]) => ({ summary: "Synthetic suggestion.", changes });
const INVALID = { status: "denied", code: "approval_invalid" };
const failed = (content: Json) => ({ status: "failed", code: "invalid_args", content });
const madeBy = (result: Json) =>
  (result.content as { records: { op: string; type: string; id: string }[] }).records;

test("C-14 propose reaches agentd as its spec says, and only with proposals", async () => {
  const n = await node();
  const file = JSON.parse(readRepoFile("specs/dist/tool-args-propose.schema.json"));
  const sent = (n.params.tools as Json[]).find((t) => t.name === "propose");
  expect(sent).toMatchObject({ name: "propose", description: file.description });
  const { properties } = (sent as { input_schema: { properties: Json } }).input_schema;
  expect(Object.keys(properties)).toEqual(Object.keys(file.properties));
  expect(JSON.stringify(sent)).not.toContain("x-hn-");
  expect(n.plain.has("propose")).toBe(false);
});

describe("asking", () => {
  test.each(["no", "an allow"])("C-13 with %s rule the user is asked first", async (rule) => {
    const n = await node();
    if (rule !== "no") {
      n.activate("permission", { rules: [{ effect: "allow", tools: ["propose"] }] });
    }
    put(n, "task", 1);
    const before = n.snapshot();
    const result = await n.propose(prop(create("task"), update("task", 1, { title: "New" })));
    expect(result).toMatchObject({
      status: "interrupted",
      approval_id: expect.any(String),
      call_hash: expect.stringMatching(/^sha256:/),
    });
    expect(n.snapshot()).toEqual(before);
  });

  test("C-12 a deny rule still denies", async () => {
    const n = await node();
    n.activate("permission", { rules: [{ effect: "deny", tools: ["propose"] }] });
    const result = await n.propose(prop(create("task")));
    expect(result).toEqual({ status: "denied", code: "rule_denied" });
    expect(n.approvals.pending()).toEqual([]);
  });

  test("C-13 after a no nothing changes, and the call cannot be repeated", async () => {
    const n = await node();
    put(n, "task", 1);
    const before = n.snapshot();
    const args = prop(create("task"), remove("task", 1));
    const approval = await n.ask(args);
    n.approvals.decide(approval, "rejected");
    expect(await n.propose(args, approval)).toEqual(INVALID as never);
    expect(n.snapshot()).toEqual(before);
  });

  test("C-13 a yes writes every change in order, once, for that call and run only", async () => {
    const n = await node();
    put(n, "task", 1);
    put(n, "task", 2);
    const args = prop(create("goal"), update("task", 1, { title: "Renamed" }), remove("task", 2));
    const approval = await n.ask(args);
    n.approvals.decide(approval, "approved");
    const changed = { ...args, summary: "Another synthetic suggestion." };
    expect(await n.propose(changed, approval)).toEqual(INVALID as never);
    const other = await n.open();
    expect(await other.propose(args, approval)).toEqual(INVALID as never);

    const result = await n.propose(args, approval);
    expect(result).toMatchObject({ status: "ok" });
    const made = madeBy(result);
    const goal = made[0]?.id as string;
    expect(made).toEqual([
      { op: "create", type: "goal", id: goal },
      { op: "update", type: "task", id: id(1) },
      { op: "delete", type: "task", id: id(2) },
    ]);
    expect(n.read("goal", goal)).toMatchObject(BODY.goal as Json);
    expect(n.read("task", id(1))?.title).toBe("Renamed");
    expect(n.read("task", id(2))).toBeUndefined();
    expect(n.record()?.untrusted).toBe(false);
    const after = n.snapshot();
    expect(await n.propose(args, approval)).toEqual(INVALID as never);
    expect(n.snapshot()).toEqual(after);
  });

  test("C-13 the yes and what was asked about survive a restart of hostd", async () => {
    const n = await node();
    put(n, "task", 1);
    put(n, "task", 2);
    const args = prop(update("task", 1, { title: "Renamed" }));
    const stale = prop(update("task", 2, { title: "Renamed" }));
    const [first, second] = [await n.ask(args), await n.ask(stale)];
    await n.wire.pause(n.handle);

    const next = await boot(n.store);
    next.sessions.recover();
    next.approvals.decide(first, "approved");
    next.approvals.decide(second, "approved");
    append(next, "updated", "task", 2, { title: "Changed by the user" });
    const wire = next.connect();
    const { handle } = await wire.accept(next.sessions.resume(wire.conn, n.runId));
    expect(await wire.call(handle, "propose", args, first)).toMatchObject({ status: "ok" });
    expect(next.read("task", id(1))?.title).toBe("Renamed");
    const refused = await wire.call(handle, "propose", stale, second);
    expect(refused).toMatchObject(failed({ error: "stale" }));
    expect(next.read("task", id(2))?.title).toBe("Changed by the user");
  });
});

describe("risk and money", () => {
  test.each<[string, Json[], string]>([
    ["a creation", [create("task")], "reversible"],
    ["an update", [update("task", 1, { title: "New" })], "reversible"],
    ["a budget", [create("transaction", { kind: "budget" })], "reversible"],
    ["a trip", [create("trip", { kind: "trip" })], "reversible"],
    ["a deletion", [remove("task", 1)], "irreversible"],
    ["a deletion among others", [create("task"), remove("task", 1)], "irreversible"],
  ])("C-13 the risk of %s", async (_name, changes, risk) => {
    const n = await node();
    put(n, "task", 1);
    const approval = await n.ask(prop(...changes));
    expect(n.approvals.get(approval)?.risk).toBe(risk as "reversible");
  });

  test.each<[string, Json]>([
    ["a new transaction", create("transaction")],
    ["a new booking", create("trip")],
    ["a budget made a transaction", update("transaction", 1, { kind: "transaction" })],
    ["a trip made a booking", update("trip", 2, { kind: "booking" })],
  ])("C-13 %s is denied and nobody is asked", async (_name, change) => {
    const n = await node();
    put(n, "transaction", 1, { kind: "budget" });
    put(n, "trip", 2, { kind: "trip" });
    const before = n.snapshot();
    const result = await n.propose(prop(create("task"), change));
    expect(result).toEqual({ status: "denied", code: "rule_denied" });
    expect(n.approvals.pending()).toEqual([]);
    expect(n.snapshot()).toEqual(before);
  });

  test.each<[string, Json]>([
    ["an update of a stored transaction", update("transaction", 1, { amount: "-1" })],
    ["a deletion of a stored transaction", remove("transaction", 1)],
    ["an update of a stored booking", update("trip", 2, { booking_reference: "SYNTH-2" })],
    ["a deletion of a stored booking", remove("trip", 2)],
  ])("C-13 %s fails as money", async (_name, change) => {
    const n = await node();
    put(n, "transaction", 1);
    put(n, "trip", 2);
    expect(await n.propose(prop(change))).toMatchObject(failed({ error: "money" }));
    expect(n.approvals.pending()).toEqual([]);
  });
});

/** A call that fails before anybody is asked, and changes nothing. */
async function refusedEarly(n: Awaited<ReturnType<typeof node>>, args: Json) {
  const before = n.snapshot();
  const result = await n.propose(args);
  expect(result).toMatchObject({ status: "failed", code: "invalid_args" });
  expect(n.approvals.pending()).toEqual([]);
  expect(n.snapshot()).toEqual(before);
  return result;
}

describe("checked before the user is asked", () => {
  const long = "x".repeat(500);
  test.each<[string, Json, string]>([
    ["no summary", { changes: [] }, ""],
    ["an unknown key", { ...prop(create("task")), risk: "read" }, ""],
    ["a bad field", prop(create("task", { priority: "high" })), "changes.0.fields.priority"],
    ["a very long field name", prop(create("task", { [long]: 1 })), ""],
    [
      "many bad changes",
      prop(...Array.from({ length: 20 }, () => create("task", { title: 1 }))),
      "",
    ],
  ])("%s is invalid, with few short issues", async (_name, args, path) => {
    const n = await node();
    const result = await refusedEarly(n, args);
    expect(result).toMatchObject({ content: { error: "invalid" }, taint: "shareable" });
    const { issues } = result.content as { issues: { path: string; code: string }[] };
    expect(issues.length).toBeGreaterThan(0);
    expect(issues.length).toBeLessThanOrEqual(8);
    for (const issue of issues) {
      expect(Object.keys(issue).sort()).toEqual(["code", "path"]);
      expect(issue.path.length).toBeLessThanOrEqual(128);
    }
    if (path) expect(issues[0]?.path).toBe(path);
  });

  test("no changes is no_changes", async () => {
    const n = await node();
    expect(await refusedEarly(n, prop())).toMatchObject(failed({ error: "no_changes" }));
  });

  const ref = (type: string, k: number) => ({ type, id: id(k) });
  /** Each makes one Proposal that names record `k` as a `type`. */
  const NAMED: [string, string, (k: number) => Json][] = [
    ["the changed record", "task", (k) => update("task", k, { title: "New" })],
    ["the deleted record", "task", (k) => remove("task", k)],
    ["a based_on id", "task", (k) => create("task", {}, [id(k)])],
    ["a ref", "place", (k) => create("calendar_event", { place_ref: ref("place", k) })],
    [
      "a ref in a list",
      "person",
      (k) => create("calendar_event", { participants: [{ person_ref: ref("person", k) }] }),
    ],
  ];
  test.each(NAMED)("C-04 %s: every unusable id gets the same answer", async (name, type, make) => {
    const n = await node("pseudonymizable");
    put(n, type, 2, {}, { data_class: "local_only" });
    put(n, type, 3);
    append(n, "deleted", type, 3, {});
    put(n, "goal", 4);
    // Unknown, above the limit, deleted, of another type. based_on has no type.
    const keys = name === "a based_on id" ? [9, 2, 3] : [9, 2, 3, 4];
    const answers = [];
    for (const k of keys) {
      const result = await refusedEarly(n, prop(create("goal"), make(k)));
      expect((result.content as Json).id).toBe(id(k));
      answers.push(JSON.parse(JSON.stringify(result).replace(id(k), "ID")));
    }
    expect(answers[0]).toEqual({
      ...failed({ error: "not_found", change: expect.any(Number), id: "ID" }),
      taint: "shareable",
    } as never);
    for (const answer of answers) expect(answer).toEqual(answers[0]);
    expect(n.record()?.mark).toBe("shareable");
  });

  test("C-04 an unusable id also carries the class of the records that were found", async () => {
    const n = await node("pseudonymizable");
    put(n, "task", 1);
    const both = prop(update("task", 1, { title: "New" }), update("task", 9, { title: "New" }));
    expect((await refusedEarly(n, both)).taint).toBe("pseudonymizable");
    expect(n.record()?.mark).toBe("pseudonymizable");
  });

  test("C-04 a field that the run may not see cannot be updated", async () => {
    const n = await node("pseudonymizable");
    put(n, "person", 1);
    const result = await refusedEarly(n, prop(update("person", 1, { handles: [] })));
    const content = { error: "above_clearance", change: expect.any(Number), field: "handles" };
    expect(result).toMatchObject({ content });
  });

  test.each<[string, Json]>([
    ["a new document", create("document")],
    ["a new body_ref", update("document", 1, { body_ref: "blob:other" })],
  ])("%s is body_ref", async (_name, change) => {
    const n = await node();
    put(n, "document", 1);
    expect(await refusedEarly(n, prop(change))).toMatchObject(failed({ error: "body_ref" }));
  });

  test.each(["todo", "in_progress", "cancelled"])("a done task cannot be %s", async (status) => {
    const n = await node();
    put(n, "task", 1, { status: "done" });
    const result = await refusedEarly(n, prop(create("goal"), update("task", 1, { status })));
    expect(result).toMatchObject(failed({ error: "refused", change: expect.any(Number) }));
  });
});

describe("class and trust of what is written", () => {
  const note = { type: "task" };
  test.each<[DataClass, string]>([
    ["shareable", "user"],
    ["pseudonymizable", "user"],
    ["local_only", "untrusted"],
  ])("C-04 C-19 a run at %s that has read %s records", async (seen, trust) => {
    const n = await node();
    put(n, "task", 1, {}, { data_class: "pseudonymizable" });
    if (seen !== "shareable") {
      put(n, "task", 2, {}, { data_class: seen, trust });
      await n.query(note);
    }
    const made = madeBy(
      await n.yes(
        prop(
          create("goal"),
          create("transaction", { kind: "budget" }),
          update("task", 1, { title: "New" }),
        ),
      ),
    );
    const mine = seen === "shareable" ? "pseudonymizable" : seen;
    const marked = trust === "untrusted" ? "untrusted" : "system";
    // The update names a pseudonymizable task, so the mark is at least that.
    const goal = n.read("goal", made[0]?.id as string);
    expect(goal).toMatchObject({ data_class: mine, trust: marked });
    const budget = n.read("transaction", made[1]?.id as string);
    expect(budget).toMatchObject({ data_class: "local_only", trust: marked });
    const task = n.read("task", id(1));
    expect(task?.data_class).toBe(mine);
    if (trust === "untrusted") expect(task?.trust).toBe("untrusted");
  });

  test("C-04 a new record of a run that saw nothing is shareable and system", async () => {
    const n = await node();
    const [goal, document] = madeBy(
      await n.yes(prop(create("goal"), create("transaction", { kind: "budget" }))),
    );
    expect(n.read("goal", goal?.id as string)).toMatchObject({
      data_class: "shareable",
      trust: "system",
    });
    expect(n.read("transaction", document?.id as string)?.data_class).toBe("local_only");
  });

  test.each<[string, Json]>([
    ["changes", update("task", 1, { title: "New" })],
    ["rests on", create("goal", {}, [id(1)])],
    ["points to", create("plan_block", {})],
  ])("C-04 the mark rises by a record that it %s, when asked", async (how, change) => {
    const n = await node();
    put(n, "task", 1, {}, { data_class: "local_only" });
    const block = { block_type: "focus", locked: false, reason_codes: [], start: at };
    const args = how === "points to" ? { ref: { type: "task", id: id(1) }, ...block } : undefined;
    expect(n.record()?.mark).toBe("shareable");
    await n.ask(prop(args ? create("plan_block", args) : change));
    expect(n.record()?.mark).toBe("local_only");
  });
});

describe("stale, and all or none", () => {
  const args = () =>
    prop(
      update("task", 1, { title: "New" }),
      create("calendar_event", { place_ref: { type: "place", id: id(2) } }, [id(3)]),
    );
  async function asked() {
    const n = await node();
    put(n, "task", 1);
    put(n, "place", 2);
    put(n, "goal", 3);
    put(n, "task", 4);
    return { n, approval: await n.ask(args()) };
  }

  test.each<[string, (n: Node) => void]>([
    ["the changed record changed", (n) => append(n, "updated", "task", 1, { priority: 1 })],
    ["the changed record is gone", (n) => append(n, "deleted", "task", 1, {})],
    ["a record it points to changed", (n) => append(n, "updated", "place", 2, { label: "B" })],
    ["a record it rests on is gone", (n) => append(n, "deleted", "goal", 3, {})],
  ])("a yes is refused as stale when %s", async (_name, change) => {
    const { n, approval } = await asked();
    change(n);
    n.approvals.decide(approval, "approved");
    const before = n.snapshot();
    expect(await n.propose(args(), approval)).toMatchObject(failed({ error: "stale" }));
    expect(n.snapshot()).toEqual(before);
    expect(await n.propose(args(), approval)).toEqual(INVALID as never);
  });

  test("an unrelated change does not matter", async () => {
    const { n, approval } = await asked();
    append(n, "updated", "task", 4, { priority: 1 });
    n.approvals.decide(approval, "approved");
    expect(await n.propose(args(), approval)).toMatchObject({ status: "ok" });
  });

  test("when the last change cannot be written, none is", async () => {
    const n = await node();
    const two = prop(create("task"), create("goal"));
    const approval = await n.ask(two);
    n.approvals.decide(approval, "approved");
    const append = n.log.append.bind(n.log);
    n.log.append = (events) => {
      // Inside the real transaction, so that only a single append of all changes leaves nothing.
      const bad = events.map((e) => (e.kind === "goal.created" ? { ...e, payload: {} } : e));
      return append(bad);
    };
    const before = n.snapshot();
    expect(await n.propose(two, approval)).toMatchObject({ status: "failed" });
    expect(n.snapshot()).toEqual(before);
  });
});

test("a shift enters the node: proposed, approved, and found by query", async () => {
  const n = await node();
  const shift = { ...BODY.calendar_event, end: "2026-03-02T17:00:00+01:00" };
  const [made] = madeBy(await n.yes(prop(create("calendar_event", shift))));
  const where = [{ field: "kind", op: "eq", value: "shift" }];
  const found = await n.query({ type: "calendar_event", where });
  expect(found.content).toMatchObject({ records: [{ ...shift, id: made?.id }] });
});

test("C-13 property: a no changes nothing, and after a yes the table is the model", async () => {
  const n = await node();
  const rng = createRng("propose");
  const model = new Map<string, string>();
  const titles = () =>
    Object.fromEntries(
      n.records().flatMap((r) => (r.body ? [[r.id, JSON.parse(String(r.body)).title]] : [])),
    );
  for (let step = 0; step < 30; step++) {
    const free = [...model.keys()];
    const changes: Json[] = [];
    for (let i = rng.int(1, 3); i > 0; i--) {
      const title = `Synthetic ${step}-${i}`;
      const op = free.length === 0 ? "create" : rng.pick(["create", "update", "delete"]);
      if (op === "create") changes.push(create("task", { title }));
      else {
        const [key] = free.splice(rng.int(0, free.length - 1), 1);
        const change = { op, type: "task", id: key, ...why, based_on: [] };
        changes.push(op === "update" ? { ...change, fields: { title } } : change);
      }
    }
    const args = prop(...changes);
    const approval = await n.ask(args);
    const isYes = rng.next() < 0.7;
    n.approvals.decide(approval, isYes ? "approved" : "rejected");
    const before = n.snapshot();
    const result = await n.propose(args, approval);
    if (!isYes) {
      expect(result).toEqual(INVALID as never);
      expect(n.snapshot()).toEqual(before);
      continue;
    }
    madeBy(result).forEach(({ op, id: key }, i) => {
      if (op === "delete") model.delete(key);
      else model.set(key, (changes[i] as { fields: { title: string } }).fields.title);
    });
    expect(titles()).toEqual(Object.fromEntries(model));
  }
});
