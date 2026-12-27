import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspect } from "node:util";
import { redact } from "@hn/log";
import type { LogEvent } from "@hn/spec-schema";
import { createRng, FakeClock, readFixtureJson, ulid } from "@hn/testkit";
import { validate } from "@hn/validate";
import type { PlatformPort } from "../../platform";
import { EventLog, entityProjector, openStore, type Store } from "../../store";
import type { HookDecision } from "../hooks/index";
import { ApprovalError, Approvals, approvalProjector, type Call, callHash } from "./index";

type Json = Record<string, unknown>;

const CANARY = `zzcanary${"q".repeat(8)}`;
const dirs: string[] = [];
const stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const clock = new FakeClock();
const rng = createRng("approvals");
const newId = () => ulid(rng, clock);
const stamp = () => {
  clock.advance(1000);
  return { id: newId(), clock: { physical: clock.now(), logical: 0, node: "node-test" } };
};

function tempPath(): string {
  const dir = mkdtempSync(join(tmpdir(), "hn-approvals-"));
  dirs.push(dir);
  return join(dir, "node.db");
}
const platform: PlatformPort = { databaseKey: async () => redact(new Uint8Array(32).fill(7)) };
async function setup(path = tempPath(), stamper = stamp) {
  const store = await openStore({ path, platform });
  stores.push(store);
  const log = new EventLog(store, [entityProjector, approvalProjector]);
  return { store, log, path, approvals: new Approvals({ store, log, stamp: stamper }) };
}
type Node = Awaited<ReturnType<typeof setup>>;

const RUN = newId();
const call = (over: Partial<Call> = {}): Call => ({
  runId: RUN,
  tool: "mcp__notes__create_page",
  risk: "reversible",
  args: { title: "Synthetic note" },
  ...over,
});
const ALLOW = { outcome: "allow" } as const;
const ASK: HookDecision = { outcome: "ask" };
const INVALID = { outcome: "deny", code: "approval_invalid" } as const;
const RULE = { outcome: "deny", code: "rule_denied" } as const;

function ask(n: Node, c: Call = call()): string {
  const r = n.approvals.resolve(ASK, c);
  if (r.outcome !== "interrupted") throw new Error(`expected interrupted, got ${r.outcome}`);
  return r.approvalId;
}
type State = "pending" | "approved" | "rejected" | "used";
function approvalIn(n: Node, state: State, c: Call = call()): string {
  const id = ask(n, c);
  if (state !== "pending") n.approvals.decide(id, state === "rejected" ? "rejected" : "approved");
  if (state === "used") expect(n.approvals.resolve(ALLOW, c, id)).toEqual(ALLOW);
  return id;
}

const events = (s: Store): LogEvent[] =>
  s.all("SELECT body FROM event ORDER BY seq").map((r) => JSON.parse(String(r.body)));
const snapshot = (n: Node) => ({ events: events(n.store), hash: n.log.stateHash() });

/** The call throws an ApprovalError, changes nothing and puts no content in the error (C-26). */
function refused(n: Node, fn: () => unknown, code?: string) {
  const before = snapshot(n);
  let e = {} as ApprovalError;
  try {
    fn();
  } catch (caught) {
    e = caught as ApprovalError;
  }
  expect(e).toBeInstanceOf(ApprovalError);
  if (code) expect(e.code as string).toBe(code);
  const text = [e.message, e.stack, JSON.stringify(e), String(e.cause), inspect(e)];
  expect(text.join("\n")).not.toContain(CANARY);
  expect(snapshot(n)).toEqual(before);
}
/** The result is exactly `expected` and nothing is written. */
function quiet(n: Node, fn: () => unknown, expected: object) {
  const before = snapshot(n);
  expect(fn()).toEqual(expected);
  expect(snapshot(n)).toEqual(before);
}

const sha = (text: string) => `sha256:${createHash("sha256").update(text).digest("hex")}`;

describe("callHash", () => {
  test("is SHA-256 of the canonical JSON of args and tool", () => {
    const text = '{"args":{"a":[2,1],"b":"x"},"tool":"mcp__notes__create_page"}';
    expect(callHash("mcp__notes__create_page", { b: "x", a: [2, 1] })).toBe(sha(text));
  });
});

describe("resolve", () => {
  test("ask, decide and use append one event each, and two identical asks are two approvals", async () => {
    const n = await setup();
    const c = call();
    const hash = callHash(c.tool, c.args);
    const result = n.approvals.resolve(ASK, c);
    const [event] = events(n.store);
    const id = event?.id ?? "";
    expect(result).toEqual({ outcome: "interrupted", approvalId: id, callHash: hash });
    expect(events(n.store)).toHaveLength(1);
    expect(event).toMatchObject({
      kind: "approval.requested",
      entity_ref: { type: "approval", id },
      trust: "untrusted",
      data_class: "local_only",
    });
    const { runId: run_id, tool, risk, args } = c;
    expect(event?.payload).toEqual({ run_id, tool, risk, args, call_hash: hash });
    expect(n.approvals.get(id)).toEqual({ ...c, id, callHash: hash, state: "pending" });
    const second = ask(n);
    expect(n.approvals.pending().map((a) => a.id)).toEqual([id, second]);
    const approval = { ...c, id, callHash: hash };
    expect(n.approvals.decide(id, "approved")).toEqual({ ...approval, state: "approved" });
    expect(n.approvals.pending()).toHaveLength(1);
    expect(n.approvals.resolve(ASK, call(), id)).toEqual(ALLOW);
    expect(n.approvals.get(id)).toEqual({ ...approval, state: "used" });
    const ref = { entity_ref: { type: "approval", id }, data_class: "local_only" };
    const [, , decided, used] = events(n.store);
    expect(decided).toMatchObject({ ...ref, kind: "approval.decided", trust: "user" });
    expect(decided?.payload).toEqual({ decision: "approved" });
    expect(used).toMatchObject({ ...ref, kind: "approval.used", trust: "system" });
    expect(used?.payload).toEqual({ run_id: RUN, risk, call_hash: hash });
  });

  test.each(["scope_denied", "depth_exceeded", "rule_denied", "hook_denied"] as const)(
    "a deny (%s) is returned as it is and keeps the approval",
    async (code) => {
      const n = await setup();
      const id = approvalIn(n, "approved");
      const deny: HookDecision = { outcome: "deny", code };
      quiet(n, () => n.approvals.resolve(ALLOW, call()), ALLOW);
      for (const approvalId of [undefined, id]) {
        quiet(n, () => n.approvals.resolve(deny, call(), approvalId), deny);
      }
      expect(n.approvals.resolve(ALLOW, call(), id)).toEqual(ALLOW);
    },
  );

  test.each<[string, unknown, Partial<Call>]>([
    ["money with allow", ALLOW, { risk: "money" }],
    ["money with ask", ASK, { risk: "money" }],
    ["an unknown outcome", { outcome: CANARY }, {}],
    ["no outcome", {}, {}],
  ])("%s is rule_denied, with or without an approval", async (_name, decision, over) => {
    const n = await setup();
    const id = approvalIn(n, "approved");
    for (const approvalId of [undefined, id]) {
      const run = () => n.approvals.resolve(decision as HookDecision, call(over), approvalId);
      quiet(n, run, RULE);
    }
    expect(n.approvals.get(id)?.state).toBe("approved");
  });

  test("C-13 approval does not cover changed arguments", async () => {
    const n = await setup();
    const args = { a: null, b: "1", list: [1, 2], deep: { x: 1 } };
    const id = approvalIn(n, "approved", call({ args }));
    // biome-ignore format: compact table
    const changed: Json[] = [
      { ...args, a: Number.POSITIVE_INFINITY }, { ...args, a: 0 }, { ...args, b: 1 },
      { ...args, list: [2, 1] }, { ...args, deep: { x: 2 } }, { ...args, deep: { x: 1, y: 1 } },
      { ...args, extra: null },
      { b: "1", list: [1, 2], deep: { x: 1 } },
    ];
    for (const other of changed) {
      quiet(n, () => n.approvals.resolve(ALLOW, call({ args: other }), id), INVALID);
    }
    const reordered = { deep: { x: 1 }, list: [1, 2], b: "1", a: null };
    expect(n.approvals.resolve(ALLOW, call({ args: reordered }), id)).toEqual(ALLOW);
  });

  test.each<[string, unknown]>([
    ["Infinity", JSON.parse("1e400")],
    ["NaN", Number.NaN],
    ["undefined", undefined],
    ["a function", () => CANARY],
    ["a Date", new Date(0)],
    ["minus zero", -0],
  ])("arguments holding %s cannot be asked for or approved", async (_name, value) => {
    const n = await setup();
    const id = approvalIn(n, "approved", call({ args: { a: null } }));
    for (const args of [{ a: value }, { [CANARY]: [{ a: value }] }]) {
      refused(n, () => n.approvals.resolve(ASK, call({ args })), "approval.invalid_call");
      quiet(n, () => n.approvals.resolve(ALLOW, call({ args }), id), INVALID);
    }
  });

  // biome-ignore format: compact table; every row has four values, or bun would pass `done` as the fourth
  test.each<[string, State, Partial<Call>, string | undefined]>([
    ["an unknown id", "approved", {}, newId()],
    ["a malformed id", "approved", {}, CANARY],
    ["an empty id", "approved", {}, ""],
    ["a pending approval", "pending", {}, undefined],
    ["a rejected approval", "rejected", {}, undefined],
    ["a used approval", "used", {}, undefined],
    ["another run", "approved", { runId: newId() }, undefined],
    ["another tool", "approved", { tool: "mcp__notes__delete_page" }, undefined],
    ["a tool whose risk class has changed", "approved", { risk: "draft" }, undefined],
  ])("%s is approval_invalid and writes nothing", async (_name, state, over, otherId) => {
    const n = await setup();
    const id = approvalIn(n, state);
    for (const decision of [ALLOW, ASK]) {
      quiet(n, () => n.approvals.resolve(decision, call(over), otherId ?? id), INVALID);
    }
  });

  test("a used approval stays used after reopening the file, even if the tool then failed", async () => {
    const n = await setup();
    const id = approvalIn(n, "used");
    // The tool fails here. Nothing gives the approval back.
    n.store.close();
    const again = await setup(n.path);
    quiet(again, () => again.approvals.resolve(ALLOW, call(), id), INVALID);
    refused(again, () => again.approvals.decide(id, "approved"), "approval.not_pending");
  });

  test("an approval that cannot be written as used does not allow", async () => {
    const n = await setup();
    const id = approvalIn(n, "approved");
    n.store.run(
      "CREATE TEMP TRIGGER test_full BEFORE INSERT ON main.event BEGIN SELECT RAISE(ABORT, 'full'); END",
    );
    expect(() => n.approvals.resolve(ALLOW, call(), id)).toThrow();
    expect(n.approvals.get(id)?.state).toBe("approved");
    n.store.close();
    expect(() => n.approvals.resolve(ALLOW, call(), id)).toThrow();
  });

  test("a repeated stamp makes resolve throw and never allow", async () => {
    const fixed = stamp();
    const n = await setup(tempPath(), () => fixed);
    const id = ask(n);
    const before = snapshot(n);
    expect(() => n.approvals.resolve(ASK, call())).toThrow();
    expect(snapshot(n)).toEqual(before);
    // The same stamp again for the use: the decision is made with a fresh one.
    new Approvals({ store: n.store, log: n.log, stamp }).decide(id, "approved");
    expect(() => n.approvals.resolve(ALLOW, call(), id)).toThrow();
    expect(n.approvals.get(id)?.state).toBe("approved");
    // A log that adds nothing is a fault in the host, so it must not look like a mismatch.
    const log = { append: () => 0 } as unknown as EventLog;
    const stuck = new Approvals({ store: n.store, log, stamp });
    refused(n, () => stuck.resolve(ALLOW, call(), id), "approval.invalid_event");
  });
});

describe("basis", () => {
  const basis = sha("synthetic records");

  test("C-13 is kept with the approval, over a replay, and given back once it is used", async () => {
    const n = await setup();
    const old = ask(n);
    const id = ask(n, { ...call(), basis } as Call);
    expect(events(n.store).at(-1)?.payload.basis).toBe(basis);
    expect(n.log.replay()).toBe(n.log.stateHash());
    expect(n.approvals.get(id)).toMatchObject({ basis });
    expect(n.approvals.get(old)).not.toHaveProperty("basis");
    n.approvals.decide(id, "approved");
    // The repeat of the call brings none: the check does not run again.
    expect(n.approvals.resolve(ASK, call(), id)).toEqual({ ...ALLOW, basis } as never);
    quiet(n, () => n.approvals.resolve(ASK, call(), id), INVALID);
  });

  test.each<[string, unknown]>([
    ["a short hash", "sha256:00"],
    ["capital digits", `sha256:${"A".repeat(64)}`],
    ["text around it", `x${basis}`],
    ["a number", 1],
    ["null", null],
  ])("a request with %s as basis is an invalid event", async (_name, bad) => {
    const n = await setup();
    ask(n, { ...call(), basis } as Call);
    const [good] = events(n.store) as [LogEvent];
    const make = (value: unknown): LogEvent => {
      const at = stamp();
      const entity_ref = { type: "approval", id: at.id };
      return { ...good, ...at, entity_ref, payload: { ...good.payload, basis: value as string } };
    };
    expect(n.log.append([make(basis)])).toBe(1);
    refused(n, () => n.log.append([make(bad)]), "approval.invalid_event");
  });
});

describe("decide", () => {
  test.each<State | "unknown">(["unknown", "approved", "rejected", "used"])(
    "refuses an approval that is %s",
    async (state) => {
      const n = await setup();
      const c = call({ args: { [CANARY]: CANARY } });
      const id = state === "unknown" ? CANARY : approvalIn(n, state, c);
      for (const decision of ["approved", "rejected"] as const) {
        refused(n, () => n.approvals.decide(id, decision), "approval.not_pending");
      }
      const open = ask(n, c);
      refused(n, () => n.approvals.decide(open, CANARY as "approved"));
    },
  );

  test("replay gives the same state hash, approvals and pending list", async () => {
    const n = await setup();
    const states: State[] = ["pending", "approved", "rejected", "used", "pending"];
    const ids = states.map((state, i) => approvalIn(n, state, call({ args: { i } })));
    const read = () => ({ all: ids.map((i) => n.approvals.get(i)), open: n.approvals.pending() });
    const before = { ...read(), hash: n.log.stateHash() };
    expect(before.all.map((a) => a?.state)).toEqual(states);
    expect(before.open.map((a) => a.id)).toEqual([ids[0] ?? "", ids[4] ?? ""]);
    expect(n.log.replay()).toBe(before.hash);
    expect({ ...read(), hash: n.log.stateHash() }).toEqual(before);
    expect(n.approvals.get(newId())).toBeUndefined();
  });
});

describe("approvalProjector with hand-made events", () => {
  const requested = (over: Json = {}, extra: Partial<LogEvent> = {}): LogEvent => {
    const at = stamp();
    const { runId: run_id, tool, risk, args } = call({ args: { note: CANARY } });
    const payload = { run_id, tool, risk, args, call_hash: callHash(tool, args), ...over };
    return {
      ...at,
      source: "test",
      kind: "approval.requested",
      entity_ref: { type: "approval", id: at.id },
      payload: JSON.parse(JSON.stringify(payload)),
      provenance: { source: "testkit" },
      trust: "untrusted",
      data_class: "local_only",
      ...extra,
    };
  };
  const later = (kind: string, id: string, payload: Json, extra: Partial<LogEvent> = {}) =>
    requested({}, { kind, entity_ref: { type: "approval", id }, payload, ...extra });
  const decided = (id: string, over: Json = {}, extra: Partial<LogEvent> = {}) =>
    later("approval.decided", id, { decision: "approved", ...over }, { trust: "user", ...extra });
  const used = (id: string, over: Json = {}, extra: Partial<LogEvent> = {}) => {
    const hash = callHash(call().tool, { note: CANARY });
    const payload = { run_id: RUN, risk: call().risk, call_hash: hash, ...over };
    return later("approval.used", id, payload, { trust: "system", ...extra });
  };
  const closed = (id: string, over: Json = {}, extra: Partial<LogEvent> = {}) =>
    later("approval.closed", id, over, { trust: "system", ...extra });
  // Each bad event is wrong in one way only, so that no other check hides the one under test.
  const elsewhere = (id: string) => ({ entity_ref: { type: "registry_object", id } });
  const own = newId();
  const hashed = (tool: string, args: unknown): Json => ({
    tool,
    args,
    call_hash: callHash(tool, args as Json),
  });

  test("accepts well-formed ones", async () => {
    const n = await setup();
    const first = requested();
    expect(n.log.append([first, decided(first.id), used(first.id)])).toBe(3);
    expect(n.approvals.get(first.id)?.state).toBe("used");
  });

  test.each<State>(["pending", "approved"])("C-13 a closed %s approval is over", async (state) => {
    const n = await setup();
    const id = approvalIn(n, state, call({ args: { note: CANARY } }));
    expect(n.log.append([closed(id)])).toBe(1);
    expect(n.approvals.pending()).toEqual([]);
    for (const event of [closed(id), decided(id), used(id)]) {
      expect(() => n.log.append([event])).toThrow(ApprovalError);
    }
  });

  // biome-ignore format: compact table of payload and envelope changes
  const BAD: [string, Json, Partial<LogEvent>?][] = [
    ["trust user", {}, { trust: "user" }],
    ["trust system", {}, { trust: "system" }],
    ["an extra key", { [CANARY]: CANARY }],
    ["no run_id", { run_id: undefined }],
    ["no tool", { tool: undefined }],
    ["no risk", { risk: undefined }],
    ["no args", { args: undefined }],
    ["no call_hash", { call_hash: undefined }],
    ["a wrong call_hash", { call_hash: sha(CANARY) }],
    ["money", { risk: "money" }],
    ["a bad tool name", hashed(`${CANARY} x`, {})],
    ["a list as args", hashed(call().tool, [CANARY])],
    ["an unknown risk", { risk: CANARY }],
    ["a malformed run_id", { run_id: CANARY }],
    ["another entity type", {}, { id: own, ...elsewhere(own) }],
    ["the id of another event", {}, { entity_ref: { type: "approval", id: own } }],
    ["a looser data class", {}, { data_class: "shareable" }],
  ];
  test.each(BAD)("refuses a request with %s", async (_name, over, extra) => {
    const n = await setup();
    const event = requested(over, extra);
    refused(n, () => n.log.append([event]));
  });

  type Make = (id: string) => LogEvent;
  // biome-ignore format: compact table of the state, then the event
  test.each<[string, State, Make]>([
    ["a decision with trust system", "pending", (id) => decided(id, {}, { trust: "system" })],
    ["a decision with trust untrusted", "pending", (id) => decided(id, {}, { trust: "untrusted" })],
    ["a decision with an extra key", "pending", (id) => decided(id, { [CANARY]: CANARY })],
    ["an empty decision", "pending", (id) => decided(id, {}, { payload: {} })],
    ["an unknown decision", "pending", (id) => decided(id, { decision: "used" })],
    ["a decision on another type", "pending", (id) => decided(id, {}, elsewhere(id))],
    ["a decision on an unknown id", "pending", () => decided(newId())],
    ["a second decision", "rejected", (id) => decided(id)],
    ["a use with trust user", "approved", (id) => used(id, {}, { trust: "user" })],
    ["a use with trust untrusted", "approved", (id) => used(id, {}, { trust: "untrusted" })],
    ["a use with an extra key", "approved", (id) => used(id, { [CANARY]: CANARY })],
    ["a use with no run_id", "approved", (id) => used(id, {}, { payload: { call_hash: sha("") } })],
    ["a use with no call_hash", "approved", (id) => used(id, {}, { payload: { run_id: RUN } })],
    ["a use on another type", "approved", (id) => used(id, {}, elsewhere(id))],
    ["a use of a pending approval", "pending", (id) => used(id)],
    ["a use of a rejected approval", "rejected", (id) => used(id)],
    ["a use of a used approval", "used", (id) => used(id)],
    ["a use with another run", "approved", (id) => used(id, { run_id: newId() })],
    ["a use with another hash", "approved", (id) => used(id, { call_hash: sha(CANARY) })],
    ["a use with another risk", "approved", (id) => used(id, { risk: "draft" })],
    ["a closing with trust user", "pending", (id) => closed(id, {}, { trust: "user" })],
    ["a closing with trust untrusted", "pending", (id) => closed(id, {}, { trust: "untrusted" })],
    ["a closing with an extra key", "pending", (id) => closed(id, { [CANARY]: CANARY })],
    ["a closing of a rejected approval", "rejected", (id) => closed(id)],
    ["a closing of a used approval", "used", (id) => closed(id)],
  ])("refuses %s", async (_name, state, make) => {
    const n = await setup();
    const id = approvalIn(n, state, call({ args: { note: CANARY } }));
    const event = make(id);
    refused(n, () => n.log.append([event]));
  });
});

describe("IPC cassettes", () => {
  type Frame = { from: "host" | "agent"; frame: Json & { params?: Json; result?: Json } };
  const spec = (id: string, value: unknown) => expect(validate(id, value).ok).toBe(true);

  test.each(["approved", "rejected"] as const)("C-13 the %s cassette", async (decision) => {
    const n = await setup();
    const path = `ipc-cassette/v1/valid/approval-${decision}.json`;
    const cassette = readFixtureJson<{ frames: Frame[] }>(path);
    spec("ipc-cassette", cassette);
    const runs = new Map<unknown, string>();
    /** The cassette's approval id and hash, bound to the host's values when they first appear. */
    const bound = new Map<unknown, string>();
    const real = (value: unknown): string => {
      const found = bound.get(value);
      if (found === undefined) throw new Error("a value that the host never made");
      return found;
    };
    let answer: ReturnType<Approvals["resolve"]> | undefined;
    let repeat: (() => unknown) | undefined;
    let first: Call | undefined;
    const results: string[] = [];
    for (const { from, frame } of cassette.frames) {
      const params = frame.params ?? {};
      if (from === "agent" && frame.method === "tool.call") {
        const { handle, tool, args, approval_id } = params as Record<string, string> & Call;
        const c = call({ runId: runs.get(handle) ?? "", tool, args });
        first ??= c;
        const id = approval_id === undefined ? undefined : real(approval_id);
        const run = () => n.approvals.resolve(ASK, c, id);
        answer = run();
        results.push(answer.outcome);
        if (id !== undefined) repeat = run;
      } else if (from === "host" && frame.result?.status === "interrupted") {
        if (answer?.outcome !== "interrupted") throw new Error("the host did not interrupt");
        bound.set(frame.result.approval_id, answer.approvalId);
        bound.set(frame.result.call_hash, answer.callHash);
        const { approvalId: approval_id, callHash: call_hash } = answer;
        spec("ipc-response", { ...frame, result: { ...frame.result, approval_id, call_hash } });
      } else if (from === "host" && params.run_id !== undefined) {
        runs.set(params.handle, String(params.run_id));
        if (frame.method !== "run.resume") continue;
        const approval_id = real(params.approval_id);
        const call_hash = real(params.call_hash);
        spec("ipc-host-request", { ...frame, params: { ...params, approval_id, call_hash } });
        n.approvals.decide(approval_id, params.decision as "approved" | "rejected");
      }
    }
    const approved = decision === "approved";
    expect(results).toEqual(approved ? ["interrupted", "allow"] : ["interrupted"]);
    const [id = ""] = bound.values();
    repeat ??= () => n.approvals.resolve(ASK, first as Call, id);
    quiet(n, repeat, INVALID);
    expect(n.approvals.get(id)?.state).toBe(approved ? "used" : "rejected");
  });
});
