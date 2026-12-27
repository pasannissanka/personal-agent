import { describe, expect, test } from "bun:test";
import { Duplex } from "node:stream";
import { redact } from "@hn/log";
import { type DataClass, type ModelTier, RunHandle } from "@hn/spec-schema";
import { Vault } from "../../vault/index";
import type { Hook } from "../hooks/index";
import {
  Dispatch,
  DispatchError,
  MAX_CALL_BYTES,
  MAX_FRAME_BYTES,
  MAX_OPEN_APPROVALS,
  type RunRecord,
} from "./index";
import {
  ARGS,
  type Frame,
  type Json,
  type Node,
  newId,
  READ,
  request,
  scope,
  setup,
  tempStore,
  Wire,
  WRITE,
} from "./setup.bun.test";

const denied = (code: string) => ({ status: "denied", code });
const failed = (code: string) => ({ status: "failed", code });
const OK = { status: "ok" };
const FORGED = `rh_${"z".repeat(22)}`;
const BANK = "mcp__bank__pay";
const PACK = "pack__planner__digest";
const MISSING = "mcp__notes__missing";
const hook = (on: Hook["on"][number], outcome: "deny" | "ask", on_ = { active: true }): Hook => ({
  on: [on],
  run: () => (on_.active ? outcome : "allow"),
});
const spend = (n: Node, runId: string, cost: number, turns = 0) =>
  n.dispatch.spend(runId, { turns, cost });
const noContent = (result: Frame) => {
  expect(result).toMatchObject(failed("tool_error"));
  expect(result.content).toBeUndefined();
};
/** Makes one call that needs an approval, and approves it. */
async function approved(n: Node, wire: Wire, handle: string) {
  const result = await wire.call(handle, WRITE);
  expect(result.status).toBe("interrupted");
  n.approvals.decide(result.approval_id, "approved");
  return result.approval_id as string;
}
async function pause(wire: Wire, handle: string) {
  expect((await wire.call(handle, WRITE)).status).toBe("interrupted");
  expect(await wire.pause(handle)).toEqual({ status: "ack" });
}

describe("run-scope handles", () => {
  test("C-10 forged or expired run handle is denied", async () => {
    const n = await setup();
    const a = await n.running();
    const b = await n.running();
    expect(await a.wire.call(FORGED, READ)).toEqual(denied("handle_invalid"));
    expect(await a.wire.call(b.handle, READ)).toEqual(denied("handle_invalid"));
    const dead: Record<string, (run: typeof a) => unknown> = {
      finished: (r) => r.wire.finish(r.handle),
      expired: (r) => n.dispatch.expire(r.runId),
      paused: (r) => pause(r.wire, r.handle),
      cancelled: async (r) => {
        const sent = r.wire.conn.cancel(r.runId, "user");
        r.wire.ack((await r.wire.hostRequest()).id);
        await sent;
      },
      resumed: async (r) => {
        await pause(r.wire, r.handle);
        expect((await r.wire.resume(r.runId)).handle).not.toBe(r.handle);
      },
    };
    for (const [how, kill] of Object.entries(dead)) {
      const run = await n.running();
      await kill(run);
      const got = await run.wire.call(run.handle, READ);
      expect([how, got]).toEqual([how, denied("handle_expired")]);
    }
    expect(n.ran).toEqual([]);
  });

  test("C-10 scope is checked on every call", async () => {
    const n = await setup();
    const { wire, handle } = await n.running({ tools: ["*"], disallowedTools: [WRITE] });
    for (const [tool, expected] of [
      [READ, OK],
      [WRITE, denied("scope_denied")],
      [READ, OK],
      [WRITE, denied("scope_denied")],
    ] as const) {
      expect(await wire.call(handle, tool)).toMatchObject(expected);
    }
    expect(n.ran.map((r) => r.tool)).toEqual([READ, READ]);
  });

  test("handles match RunHandle and never repeat", async () => {
    const n = await setup();
    const handles: string[] = [];
    for (let i = 0; i < 20; i++) handles.push((await n.running()).handle);
    const run = await n.running();
    await pause(run.wire, run.handle);
    handles.push(run.handle, (await run.wire.resume(run.runId)).handle);
    for (const h of handles) expect(RunHandle.safeParse(h).success).toBe(true);
    expect(new Set(handles).size).toBe(handles.length);
  });

  test("after cancel, run.finish is acked and reported once", async () => {
    const n = await setup();
    const { wire, runId, handle } = await n.running();
    const sent = wire.conn.cancel(runId, "budget");
    wire.ack((await wire.hostRequest()).id);
    await sent;
    expect(await wire.finish(handle)).toEqual({ status: "ack" });
    n.dispatch.expire(runId);
    wire.conn.close();
    const end = { by: "agent", outcome: "completed", summary: "Synthetic plan drafted." };
    expect(n.ended).toEqual([[runId, end]]);
  });
});

describe("order of checks", () => {
  // Each call breaks two rules; the earlier one answers.
  const cases: [string, Json, Partial<Parameters<typeof request>[1]>, string, string, Frame][] = [
    ["handle before tool", {}, {}, MISSING, "{}", denied("handle_invalid")],
    ["tool before args", {}, {}, MISSING, '{"n":-0}', denied("scope_denied")],
    ["args before budget", {}, { maxTurns: 0 }, READ, '{"n":-0}', failed("invalid_args")],
    ["infinite number", {}, {}, READ, '{"n":1e400}', failed("invalid_args")],
    ["budget before scope", {}, { maxTurns: 0, tools: [] }, READ, "{}", denied("budget_exceeded")],
    [
      "rules before class",
      { rule: true },
      { dataClearance: "shareable" },
      WRITE,
      "{}",
      denied("rule_denied"),
    ],
    [
      "class before hook objects",
      { object: true },
      { dataClearance: "shareable" },
      WRITE,
      "{}",
      denied("scope_denied"),
    ],
    ["hook objects before hooks", { object: true }, {}, WRITE, "{}", denied("hook_denied")],
    ["hooks before approvals", { hook: true }, {}, WRITE, "{}", denied("hook_denied")],
  ];
  test.each(cases)("%s", async (name, has, granted, tool, args, expected) => {
    let hooked = 0;
    const count: Hook = {
      on: ["PreToolUse"],
      run: () => {
        hooked++;
        return has.hook ? "deny" : "allow";
      },
    };
    const n = await setup({ hooks: [count] });
    if (has.rule) n.activate("permission", { rules: [{ effect: "deny", tools: [WRITE] }] });
    if (has.object) n.activate("hook", {});
    const { wire, handle } = await n.running({ tools: ["*"], ...granted });
    const h = name === "handle before tool" ? FORGED : handle;
    const params = `{"handle":"${h}","call_id":"${newId()}","tool":"${tool}","args":${args}}`;
    wire.write(`{"jsonrpc":"2.0","id":1,"method":"tool.call","params":${params}}\n`);
    expect(await wire.answer()).toMatchObject(expected);
    expect(n.ran).toEqual([]);
    expect(n.approvals.pending()).toEqual([]);
    expect(hooked).toBe(has.hook ? 1 : 0);
  });

  const late: [string, (n: Node, runId: string, on: { active: boolean }) => void, string][] = [
    ["budget", (n, id) => spend(n, id, 2), "budget_exceeded"],
    [
      "a rule",
      (n) => n.activate("permission", { rules: [{ effect: "deny", tools: [WRITE] }] }),
      "rule_denied",
    ],
    ["a hook object", (n) => n.activate("hook", {}), "hook_denied"],
    ["a hook", (_n, _id, on) => Object.assign(on, { active: true }), "hook_denied"],
  ];
  test.each(late)("an approval is not used up when %s refuses", async (_name, change, code) => {
    const on = { active: false };
    const n = await setup({ hooks: [hook("PreToolUse", "deny", on)] });
    const { wire, runId, handle } = await n.running();
    const id = await approved(n, wire, handle);
    change(n, runId, on);
    expect(await wire.call(handle, WRITE, ARGS, id)).toEqual(denied(code));
    expect(n.approvals.get(id)?.state).toBe("approved");
    expect(n.ran).toEqual([]);
  });
});

describe("budget", () => {
  const cases: [string, number, number, number, number, boolean][] = [
    // label, maxTurns, maxBudget, turns, spent, allowed
    ["no turns at all", 0, 1, 0, 0, false],
    ["the last turn", 1, 1, 1, 0, true],
    ["a turn too many", 1, 1, 2, 0, false],
    ["exactly the budget", 5, 1, 0, 1, true],
    ["over the budget", 5, 1, 0, 1.01, false],
    ["a free run", 5, 0, 0, 0, true],
  ];
  test.each(cases)("%s", async (_name, maxTurns, maxBudget, turns, cost, allowed) => {
    const n = await setup();
    const { wire, runId, handle } = await n.running({ maxTurns, maxBudget });
    spend(n, runId, cost, turns);
    expect(await wire.call(handle, READ)).toMatchObject(allowed ? OK : denied("budget_exceeded"));
  });

  test("C-10 run.usage from agentd changes nothing: no turn and no cost", async () => {
    const n = await setup();
    const { wire, runId, handle } = await n.running({ maxTurns: 1 });
    for (let i = 0; i < 3; i++) wire.usage(handle);
    expect(await wire.call(handle, READ)).toMatchObject(OK);
    expect(n.dispatch.record(runId)).toMatchObject({ turns: 0, spent: 0 });
  });

  test("C-10 begin counts one turn at once, and its charge adds the cost", async () => {
    const n = await setup();
    const { wire, runId, handle } = await n.running();
    const run = await n.gate(wire, handle);
    const charge = run.begin(true);
    expect(n.dispatch.record(runId)).toMatchObject({ turns: 1, spent: 0 });
    charge?.(0.25);
    expect(n.dispatch.record(runId)).toMatchObject({ turns: 1, spent: 0.25 });
  });

  test.each([0, 2])("C-10 a run with maxTurns %i may make that many requests", async (maxTurns) => {
    const n = await setup();
    const { wire, runId, handle } = await n.running({ maxTurns });
    const run = await n.gate(wire, handle);
    for (let i = 0; i < maxTurns; i++) expect(run.begin(false)).toBeFunction();
    expect(run.begin(false)).toBeUndefined();
    expect(n.dispatch.record(runId)?.turns).toBe(maxTurns);
    // A tool call keeps its rule: the last turn may still use its tools.
    expect(await wire.call(handle, READ)).toMatchObject(maxTurns ? OK : denied("budget_exceeded"));
  });

  test.each<[string, number, number, boolean, boolean]>([
    // label, maxBudget, spent, paid allowed, free allowed
    ["money left", 1, 0.5, true, true],
    ["exactly the budget", 1, 1, false, true],
    ["over the budget", 1, 1.01, false, false],
    ["a run without budget", 0, 0, false, true],
  ])("C-10 %s decides what may begin", async (_name, maxBudget, spent, paid, free) => {
    const n = await setup();
    const { wire, runId, handle } = await n.running({ maxBudget });
    const run = await n.gate(wire, handle);
    spend(n, runId, spent);
    expect(run.begin(true) !== undefined).toBe(paid);
    expect(run.begin(false) !== undefined).toBe(free);
    expect(n.dispatch.record(runId)?.turns).toBe(Number(paid) + Number(free));
  });

  test.each<[number, boolean]>([
    [1, true],
    [1.5, false],
  ])("C-11 a parent that has spent %p limits its child too", async (spent, free) => {
    const n = await setup();
    const parent = await n.running();
    const child = await parent.wire.start(request({ parentId: parent.runId }));
    const run = await n.gate(parent.wire, child.handle);
    spend(n, parent.runId, spent);
    expect(run.begin(true)).toBeUndefined();
    expect(run.begin(false) !== undefined).toBe(free);
  });

  test.each(["pauses", "is cancelled", "finishes", "is expired"])(
    "C-10 a run that %s may make no request",
    async (how) => {
      const n = await setup();
      const { wire, runId, handle } = await n.running();
      const run = await n.gate(wire, handle);
      if (how === "pauses") await wire.pause(handle);
      if (how === "is cancelled") await wire.accept(wire.conn.cancel(runId, "user"));
      if (how === "finishes") await wire.finish(handle);
      if (how === "is expired") n.dispatch.expire(runId);
      expect(run.begin(false)).toBeUndefined();
      expect(n.dispatch.record(runId)?.turns ?? 0).toBe(0);
    },
  );

  test("C-11 a request is refused when storing its count ends the run", async () => {
    const down = { on: false };
    const n = await setup({ onCount: () => void (down.on && fail()) });
    const parent = await n.running();
    const child = await parent.wire.start(request({ parentId: parent.runId }));
    const run = await n.gate(parent.wire, child.handle);
    await pause(parent.wire, parent.handle);
    down.on = true;
    expect(run.begin(true)).toBeUndefined();
    expect(n.dispatch.size).toBe(0);
  });

  test.each(["finishes", "is expired"])(
    "C-11 a request that is open when its subagent %s is charged to the parent",
    async (how) => {
      const counted: string[] = [];
      const n = await setup({ onCount: (id) => void counted.push(id) });
      const parent = await n.running();
      const child = await parent.wire.start(request({ parentId: parent.runId }));
      const charge = (await n.gate(parent.wire, child.handle)).begin(true);
      await pause(parent.wire, parent.handle);
      if (how === "finishes") await parent.wire.finish(child.handle);
      else n.dispatch.expire(child.runId);
      counted.length = 0;
      charge?.(0.25);
      // Its one turn is the start of the subagent.
      expect(n.dispatch.record(parent.runId)).toMatchObject({ turns: 1, spent: 0.25 });
      expect(counted).toEqual([parent.runId]);
    },
  );

  test.each([Number.NaN, -1, Number.POSITIVE_INFINITY])(
    "a cost that is %p uses up the whole budget",
    async (bad) => {
      const n = await setup();
      const parent = await n.running();
      const child = await parent.wire.start(request({ parentId: parent.runId }));
      const run = await n.gate(parent.wire, child.handle);
      run.begin(true)?.(bad);
      run.begin(true)?.(0.01);
      expect(run.begin(false)).toBeUndefined();
      for (const { handle } of [parent, child]) {
        expect(await parent.wire.call(handle, READ)).toEqual(denied("budget_exceeded"));
      }
      expect(n.dispatch.record(parent.runId)?.spent).toBeGreaterThan(1);
    },
  );

  test("C-11 a child gets what its parent has left and spends against it", async () => {
    const n = await setup();
    const wire = n.connect();
    const parent = { wire, ...(await wire.start(request({ briefClass: "local_only" }))) };
    spend(n, parent.runId, 0.4, 3);
    const child = await parent.wire.start(request({ parentId: parent.runId }));
    expect(child.params.parent_run_id).toBe(parent.runId);
    const record = n.dispatch.record(child.runId);
    expect(record).toMatchObject({ parentId: parent.runId, mark: "local_only" });
    expect(record?.scope).toMatchObject({ maxTurns: 7, spawnDepth: 0 });
    expect(record?.scope.maxBudget).toBeCloseTo(0.6);
    spend(n, child.runId, 0.25, 1);
    expect(n.dispatch.record(parent.runId)?.spent).toBeCloseTo(0.65);
    spend(n, parent.runId, 1);
    expect(await parent.wire.call(child.handle, READ)).toEqual(denied("budget_exceeded"));
  });

  test("resume and restore keep turns, spent, mark and depth", async () => {
    const n = await setup();
    const parent = await n.running();
    const child = await parent.wire.start(request({ parentId: parent.runId }));
    spend(n, child.runId, 0.3, 2);
    await pause(parent.wire, child.handle);
    await pause(parent.wire, parent.handle);
    const [up, down] = [parent.runId, child.runId].map((id) => n.dispatch.record(id));
    if (!up || !down) throw new Error("no record");
    await parent.wire.resume(child.runId);
    expect(n.dispatch.record(child.runId)).toEqual(down);

    const next = new Dispatch(n.options);
    expect(() => next.restore(down)).toThrow(DispatchError);
    next.restore(up);
    next.restore(down);
    expect(() => next.restore(up)).toThrow(DispatchError);
    expect(next.record(child.runId)).toEqual(down);
    const wire = new Wire(next);
    const { handle } = await wire.resume(child.runId);
    expect(next.record(child.runId)).toEqual(down);
    expect(await wire.call(handle, READ)).toMatchObject(OK);
  });
});

describe("data class and tier of a run", () => {
  const above = { code: "dispatch.above_clearance" };
  /** Starts a run that has to be refused before anything goes out. */
  async function refused(wire: Wire, over: Parameters<typeof request>) {
    const sent = wire.conn.start(request(...over));
    const got = sent.then(
      () => "started",
      (e: unknown) => e,
    );
    const before = wire.received.length;
    const first = await Promise.race([got, settle().then(() => "sent")]);
    expect(first).toBeInstanceOf(DispatchError);
    expect(first).toMatchObject(above);
    expect(wire.received).toHaveLength(before);
  }

  test.each<[DataClass, DataClass]>([
    ["local_only", "shareable"],
    ["local_only", "pseudonymizable"],
    ["pseudonymizable", "shareable"],
  ])("C-04 no run starts with a %s brief and clearance %s", async (briefClass, dataClearance) => {
    const n = await setup();
    await refused(n.connect(), [{ briefClass }, { dataClearance }]);
    expect(n.started).toEqual([]);
    expect(n.dispatch.size).toBe(0);
  });

  test("C-04 no run starts with a prompt above its clearance", async () => {
    const n = await setup();
    n.agent("written_by_user", "Synthetic prompt.", { author: "user" });
    const agent = "written_by_user";
    await refused(n.connect(), [{ agent }, { dataClearance: "pseudonymizable" }]);
    expect(n.started).toEqual([]);
    const run = await n.running({}, { agent });
    expect(n.dispatch.record(run.runId)?.mark).toBe("local_only");
  });

  test("C-04 a brief of the clearance itself is allowed", async () => {
    const n = await setup();
    const run = await n.running({ dataClearance: "shareable" }, { briefClass: "shareable" });
    expect(n.dispatch.record(run.runId)?.mark).toBe("shareable");
  });

  test("C-04 C-11 no subagent starts with a parent mark above its clearance", async () => {
    const n = await setup();
    const parent = await n.running({}, { briefClass: "local_only" });
    const over = [{ parentId: parent.runId }, { dataClearance: "pseudonymizable" }] as const;
    await refused(parent.wire, [...over]);
    expect([n.started.length, n.dispatch.size]).toEqual([1, 1]);
  });

  test("C-04 C-11 a parent marked above its own clearance can start no subagent", async () => {
    const run = async () => ({ status: "ok", content: "synthetic", dataClass: "local_only" });
    const n = await setup({ tools: { [READ]: { run } } });
    const parent = await n.running({ dataClearance: "pseudonymizable" });
    noContent(await parent.wire.call(parent.handle, READ));
    // The child asks for local_only, and gets no more than its parent has.
    await refused(parent.wire, [{ parentId: parent.runId }]);
    expect(n.started).toHaveLength(1);
  });

  test.each<ModelTier>(["local", "small", "large", "inherit"])(
    "C-04 a subagent of a local run that asks for tier %s runs local",
    async (tier) => {
      const n = await setup();
      const parent = await n.running({}, { tier: "local" });
      const child = await parent.wire.start(request({ parentId: parent.runId, tier }));
      expect(child.params.tier).toBe("local");
      expect(n.dispatch.record(child.runId)?.tier).toBe("local");
    },
  );

  test.each<[string, (n: Node, wire: Wire, handle: string, runId: string) => unknown]>([
    ["finishes", (_, wire, handle) => wire.finish(handle)],
    [
      "fails",
      (_, wire, handle) => {
        wire.post("run.finish", { handle, outcome: "failed", error_code: "SYNTHETIC" });
        return wire.answer();
      },
    ],
    [
      "is cancelled",
      async (_, wire, handle, runId) => {
        const cancelled = wire.conn.cancel(runId, "user");
        wire.ack((await wire.hostRequest()).id);
        await cancelled;
        await wire.finish(handle);
      },
    ],
    ["is ended by the host", (n, _wire, _handle, runId) => n.dispatch.expire(runId)],
  ])(
    "C-04 C-19 what a subagent has seen counts for its parent at once when it %s",
    async (_, end) => {
      const n = await setup({ tools: { [WRITE]: { risk: "read" } } });
      const { wire, runId } = await n.running({}, { briefTrusted: true });
      const child = await wire.start(request({ parentId: runId }));
      await wire.call(child.handle, WRITE);
      expect(n.dispatch.record(runId)).toMatchObject({ mark: "shareable", untrusted: false });
      await end(n, wire, child.handle, child.runId);
      expect(n.dispatch.record(runId)).toMatchObject({ mark: "local_only", untrusted: true });
    },
  );

  test("C-04 a parent that ends with its subagent has the mark of both in its record", async () => {
    const n = await setup({ tools: { [WRITE]: { risk: "read" } } });
    const { wire, runId } = await n.running();
    const child = await wire.start(request({ parentId: runId }));
    await wire.call(child.handle, WRITE);
    const cancelled = wire.conn.cancel(runId, "user");
    wire.ack((await wire.hostRequest()).id);
    await cancelled;
    n.dispatch.expire(runId);
    expect(n.finals.map(({ mark }) => mark)).toEqual(["local_only", "local_only"]);
  });

  test("C-04 a stored subagent of a local run comes back local, whatever its record says", async () => {
    const n = await setup();
    const { runId, wire, handle } = await n.running({}, { tier: "local" });
    const child = await wire.start(request({ parentId: runId }));
    await pause(wire, child.handle);
    await pause(wire, handle);
    const [up, down] = [runId, child.runId].map((id) => n.dispatch.record(id));
    if (!up || !down) throw new Error("no record");
    const next = new Dispatch(n.options);
    next.restore(up);
    next.restore({ ...down, tier: "small" });
    expect((await new Wire(next).resume(child.runId)).tier).toBe("local");
  });

  test("C-04 C-19 a failed result raises the mark like any other", async () => {
    const run = async () => ({
      status: "failed",
      code: "unavailable",
      content: "synthetic",
      dataClass: "local_only",
    });
    const n = await setup({ tools: { [READ]: { run } } });
    const { wire, runId, handle } = await n.running();
    expect(await wire.call(handle, READ)).toMatchObject({ status: "failed", taint: "local_only" });
    expect(n.dispatch.record(runId)?.mark).toBe("local_only");
  });

  test("C-04 paused state does not raise the mark: the host's record alone counts", async () => {
    const n = await setup();
    const { wire, runId, handle } = await n.running();
    const state = "synthetic state that claims to hold local_only data";
    await wire.pause(handle, state);
    const next = new Dispatch(n.options);
    const record = n.dispatch.record(runId) as RunRecord;
    next.restore(record);
    const how = { approvalId: newId(), callHash: `sha256:${"0".repeat(64)}`, state };
    for (const [dispatch, on] of [
      [n.dispatch, wire],
      [next, new Wire(next)],
    ] as const) {
      await on.accept(on.conn.resume(runId, { ...how, decision: "approved" }));
      expect(dispatch.record(runId)?.mark).toBe("shareable");
    }
  });
});

describe("permissions, hooks and approvals", () => {
  test.each([
    ["permission", "rule_denied"],
    ["hook", "hook_denied"],
  ] as const)("C-12 a registry that cannot give %s objects denies", async (kind, code) => {
    const n = await setup();
    const { wire, handle } = await n.running();
    n.flags.registryThrows = kind;
    expect(await wire.call(handle, READ)).toEqual(denied(code));
    expect(n.ran).toEqual([]);
  });

  const steps = (...names: string[]) => ({
    [BANK]: { risk: "money" },
    mcp__notes__send: { risk: "irreversible" },
    [PACK]: { steps: names, risk: undefined, dataClass: undefined },
    pack__planner__outer: { steps: [PACK], risk: undefined, dataClass: undefined },
    checked: { check: () => ({ basis: "", dataClass: "shareable" }) },
  });
  test.each([
    ["its riskiest step asks", [READ, "mcp__notes__send"], {}, PACK, { status: "interrupted" }],
    [
      "its most private step",
      [READ, WRITE],
      { dataClearance: "shareable" },
      PACK,
      denied("scope_denied"),
    ],
    ["a denied step", [READ], { rule: true }, PACK, denied("rule_denied")],
    ["an unknown step", [READ, MISSING], {}, PACK, { status: "denied" }],
    ["a pack tool as a step", [READ], {}, "pack__planner__outer", { status: "denied" }],
    ["a step with a check", ["checked"], {}, PACK, { status: "denied" }],
    ["harmless steps", [READ], {}, PACK, OK],
  ] as const)("a pack tool: %s", async (_name, names, has: Json, tool, expected) => {
    const n = await setup({ tools: steps(...names) });
    if (has.rule) n.activate("permission", { rules: [{ effect: "deny", tools: [READ] }] });
    const { dataClearance = "local_only" } = has as { dataClearance?: "shareable" };
    const { wire, handle } = await n.running({ tools: ["*"], dataClearance });
    expect(await wire.call(handle, tool)).toMatchObject(expected);
    expect(n.ran).toHaveLength(expected === OK ? 1 : 0);
  });

  test("C-13 money-class call is never dispatched", async () => {
    const n = await setup({ tools: steps(READ, BANK) });
    const { wire, handle } = await n.running({ tools: ["*"] });
    for (const tool of [BANK, PACK]) {
      expect(await wire.call(handle, tool)).toEqual(denied("rule_denied"));
    }
    expect(n.ran).toEqual([]);
    expect(n.approvals.pending()).toEqual([]);
  });

  test("C-13 approval does not cover changed arguments, and is used once", async () => {
    const n = await setup();
    const { wire, handle } = await n.running();
    const id = await approved(n, wire, handle);
    const changed = await wire.call(handle, WRITE, { title: "Another synthetic note" }, id);
    expect(changed).toEqual(denied("approval_invalid"));
    expect(await wire.call(handle, WRITE, ARGS, id)).toMatchObject(OK);
    expect(await wire.call(handle, WRITE, ARGS, id)).toEqual(denied("approval_invalid"));
    expect(n.ran).toHaveLength(1);
  });

  test("hooks run again on the approved repeat", async () => {
    let seen = 0;
    const n = await setup({
      hooks: [{ on: ["PreToolUse"], run: () => (seen++ < 9 ? "allow" : "deny") }],
    });
    const { wire, handle } = await n.running();
    const id = await approved(n, wire, handle);
    await wire.call(handle, WRITE, ARGS, id);
    expect(seen).toBe(2);
  });

  test("a PostToolUse deny answers failed without content, and the mark is raised", async () => {
    const n = await setup({
      hooks: [hook("PostToolUse", "deny")],
      tools: { [WRITE]: { risk: "draft" } },
    });
    const { wire, runId, handle } = await n.running();
    noContent(await wire.call(handle, WRITE));
    expect(n.ran).toHaveLength(1);
    expect(n.dispatch.record(runId)?.mark).toBe("local_only");
  });

  test("when approvals throw, nothing runs and the answer is -32603", async () => {
    const n = await setup();
    const { wire, handle } = await n.running();
    n.approvals.resolve = () => {
      throw new Error("zzsynthetic-detail");
    };
    for (const tool of [READ, WRITE]) {
      const got = await wire.call(handle, tool);
      expect(got.error?.code).toBe(-32603);
      expect(JSON.stringify(got)).not.toContain("zzsynthetic");
    }
    expect(n.ran).toEqual([]);
  });

  test("arguments that the log refuses are a bad call", async () => {
    const n = await setup();
    const { wire, handle } = await n.running();
    let deep: Json = {};
    for (let i = 0; i < 70; i++) deep = { deep };
    expect(await wire.call(handle, WRITE, deep)).toMatchObject(failed("invalid_args"));
    expect(n.ran).toEqual([]);
    expect(n.approvals.pending()).toEqual([]);
  });

  test("the open approvals of one run are capped", async () => {
    let checks = 0;
    const check = () => {
      checks++;
      return { basis: `sha256:${"0".repeat(64)}`, dataClass: "shareable" };
    };
    const n = await setup({ tools: { [WRITE]: { check } } });
    const { wire, handle } = await n.running();
    for (let i = 0; i < MAX_OPEN_APPROVALS; i++) {
      expect((await wire.call(handle, WRITE)).status).toBe("interrupted");
    }
    expect(await wire.call(handle, WRITE)).toEqual(denied("budget_exceeded"));
    expect(n.approvals.pending()).toHaveLength(MAX_OPEN_APPROVALS);
    // A run that may not ask learns nothing from the check either.
    expect(checks).toBe(MAX_OPEN_APPROVALS);
    const other = await n.running();
    expect((await other.wire.call(other.handle, WRITE)).status).toBe("interrupted");
    n.approvals.decide(n.approvals.pending()[0]?.id ?? "", "rejected");
    expect((await wire.call(handle, WRITE)).status).toBe("interrupted");
  });

  test("the tool gets the checked arguments, frozen", async () => {
    const meddle = (args: unknown) => {
      try {
        (args as { nested: { list: number[] } }).nested.list.push(2);
      } catch {}
    };
    const risk = (args: unknown) => {
      meddle(args);
      return "read";
    };
    const meddler: Hook = {
      on: ["PreToolUse"],
      run: (event) => {
        if (event.name === "PreToolUse") meddle(event.args);
        return "allow";
      },
    };
    const n = await setup({ hooks: [meddler], tools: { [READ]: { risk } } });
    const { wire, handle } = await n.running();
    expect(await wire.call(handle, READ, { nested: { list: [1] } })).toMatchObject(OK);
    const args = n.ran[0]?.args as { nested: { list: number[] } };
    expect(args).toEqual({ nested: { list: [1] } });
    expect([args, args.nested, args.nested.list].every(Object.isFrozen)).toBe(true);
  });
});

describe("data class", () => {
  const gives = (content: unknown, dataClass = "shareable") => ({
    [READ]: {
      dataClass: "pseudonymizable",
      run: async () => ({ status: "ok", content, dataClass }),
    },
  });

  test("C-04 the mark is the most private of brief, tool and result", async () => {
    const n = await setup({ tools: gives("synthetic") });
    const { wire, runId, handle } = await n.running();
    expect(n.dispatch.record(runId)?.mark).toBe("shareable");
    expect(await wire.call(handle, READ)).toMatchObject({ ...OK, taint: "shareable" });
    expect(n.dispatch.record(runId)?.mark).toBe("pseudonymizable");
  });

  test("C-04 a result above the clearance is withheld and still marks the run", async () => {
    const n = await setup({ tools: gives("synthetic private", "local_only") });
    const { wire, runId, handle } = await n.running({ dataClearance: "pseudonymizable" });
    noContent(await wire.call(handle, READ));
    expect(n.dispatch.record(runId)?.mark).toBe("local_only");
  });

  const cycle: Json = {};
  cycle.self = cycle;
  test.each([
    ["throws", undefined],
    ["a bigint", 1n],
    ["a function", { f: () => 1 }],
    ["NaN", [Number.NaN]],
    ["a cycle", cycle],
  ])("a tool that gives %s fails without content", async (name, content) => {
    const run = async () => {
      throw new Error("synthetic tool failure");
    };
    const n = await setup({ tools: name === "throws" ? { [READ]: { run } } : gives(content) });
    const { wire, handle } = await n.running();
    noContent(await wire.call(handle, READ));
  });

  const CANARY = `zzcanary"\n${"q".repeat(8)}`;
  type Context = { secret: (ref: string) => { reveal(): string } | undefined };
  const leaks: [string, (s: string) => unknown][] = [
    ["content", (s) => ({ header: `Bearer ${s}` })],
    ["a nested key", (s) => ({ a: [{ [s]: 1 }] })],
    ["failed content", (s) => ({ failed: s })],
    ["a thrown error", (s) => new Error(s)],
    ["an unrevealed Redacted", () => undefined],
  ];
  test.each(leaks)("C-01 C-21 no response carries a secret: %s", async (name, leak) => {
    const store = await tempStore();
    const key = { vaultKey: async () => redact(new Uint8Array(32).fill(9)) };
    const vault = await Vault.open(store, key);
    vault.set("notes/token", redact(CANARY));
    const run = async (_args: Json, context: Context) => {
      const secret = context.secret("notes/token");
      const unrevealed = name === "an unrevealed Redacted";
      const content = unrevealed ? { secret } : leak(secret?.reveal() ?? "");
      if (content instanceof Error) throw content;
      const status = name === "failed content" ? "failed" : "ok";
      return { status, code: "tool_error", content, dataClass: "shareable" };
    };
    const n = await setup({ secret: (ref) => vault.get(ref), tools: { [READ]: { run } } });
    const { wire, handle } = await n.running();
    const result = await wire.call(handle, READ);
    expect(n.ran).toHaveLength(1);
    expect(["ok", "failed"]).toContain(result.status);
    const bytes = Buffer.concat(wire.received).toString("utf8");
    expect(bytes).not.toContain("zzcanary");
  });
});

describe("protocol", () => {
  const line = (body: Json) => `${JSON.stringify({ jsonrpc: "2.0", ...body })}\n`;
  const bad: [string, string | Buffer, number | null, number][] = [
    ["bad JSON", "{nope\n", null, -32700],
    ["bad UTF-8", Buffer.from([0x22, 0xff, 0x22, 0x0a]), null, -32700],
    ["an unknown method", line({ id: 7, method: "vault.read", params: {} }), 7, -32601],
    ["a host-only method", line({ id: 7, method: "run.start", params: {} }), 7, -32601],
    ["missing params", line({ id: 7, method: "tool.call", params: { handle: FORGED } }), 7, -32602],
    [
      "an extra param",
      line({ id: 7, method: "run.pause", params: { handle: FORGED, state: "s", run_id: "x" } }),
      7,
      -32602,
    ],
  ];
  test.each(bad)("%s is a protocol error", async (_name, bytes, id, code) => {
    const n = await setup();
    const wire = n.connect();
    wire.write(bytes);
    const got = await wire.answer();
    expect(got).toMatchObject({ id, error: { code } });
    if (code === -32601) expect(got.error.hn_code).toBe("IPC_UNKNOWN_METHOD");
  });

  test("frames may be split inside a character or share a chunk", async () => {
    const n = await setup();
    const { wire, handle } = await n.running();
    const call = (id: number) =>
      line({
        id,
        method: "tool.call",
        params: { handle, call_id: newId(), tool: READ, args: { q: "東京" } },
      });
    const bytes = Buffer.from(call(1));
    const cut = bytes.indexOf(Buffer.from("東")) + 1;
    wire.write(bytes.subarray(0, cut));
    await new Promise((resolve) => setImmediate(resolve));
    wire.write(bytes.subarray(cut));
    expect(await wire.answer()).toMatchObject(OK);
    wire.write(call(2) + call(3));
    expect(await wire.answer()).toMatchObject(OK);
    expect(await wire.answer()).toMatchObject(OK);
    expect(n.ran.map((r) => r.args)).toEqual(Array(3).fill({ q: "東京" }));
  });

  test("an id that is still open is refused", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const run = () => held.then(() => ({ status: "ok", content: 1, dataClass: "shareable" }));
    const n = await setup({ tools: { [READ]: { run } } });
    const { wire, handle } = await n.running();
    const params = { handle, call_id: newId(), tool: READ, args: {} };
    wire.post("tool.call", params, 5);
    wire.post("tool.call", params, 5);
    expect(await wire.answer()).toMatchObject({ id: null, error: { code: -32600 } });
    release();
    expect(await wire.answer()).toMatchObject(OK);
  });

  const breaks: [string, (wire: Wire, startId: number) => void][] = [
    ["close()", (w) => w.conn.close()],
    ["the socket closes", (w) => w.socket.destroy()],
    [
      "a tool result from agentd",
      (w, id) =>
        w.send({ jsonrpc: "2.0", id, result: { status: "ok", content: 1, taint: "shareable" } }),
    ],
    ["a reply to nothing", (w) => w.ack(999)],
    ["a line over the cap", (w) => w.write(Buffer.alloc(MAX_FRAME_BYTES + 1, "a"))],
  ];
  test.each(breaks)("%s ends the running runs and keeps the paused", async (name, act) => {
    const n = await setup();
    const { wire, runId } = await n.running();
    const paused = await wire.start();
    await pause(wire, paused.handle);
    const open = wire.conn.start(request()).catch((e: DispatchError) => e.code);
    const frame = await wire.hostRequest();
    act(wire, frame.id);
    expect(await open).toBe("dispatch.closed");
    if (name !== "the socket closes") await wire.closed;
    expect(n.ended.filter(([id]) => id !== frame.params.run_id)).toEqual([[runId, { by: "host" }]]);
    const other = n.connect();
    await other.resume(paused.runId);
  });

  test("an error reply rejects with dispatch.refused and ends the new run", async () => {
    const n = await setup();
    const wire = n.connect();
    const sent = wire.conn.start(request()).catch((e: DispatchError) => e.code);
    const { id, params } = await wire.hostRequest();
    wire.send({ jsonrpc: "2.0", id, error: { code: -32603, message: "Synthetic refusal" } });
    expect(await sent).toBe("dispatch.refused");
    expect(n.ended).toEqual([[params.run_id, { by: "host" }]]);
    expect(await wire.call(params.handle, READ)).toEqual(denied("handle_expired"));
  });

  test.each(["expire", "finish"])("%s of a parent ends its children once", async (how) => {
    const n = await setup();
    const parent = await n.running();
    const child = await parent.wire.start(request({ parentId: parent.runId }));
    if (how === "expire") n.dispatch.expire(parent.runId);
    else await parent.wire.finish(parent.handle);
    expect(await parent.wire.call(child.handle, READ)).toEqual(denied("handle_expired"));
    parent.wire.conn.close();
    expect(n.ended.map(([id]) => id).sort()).toEqual([parent.runId, child.runId].sort());
  });

  test("a pause that cannot be stored is refused, and the run is not paused", async () => {
    const n = await setup();
    const { wire, runId, handle } = await n.running();
    await wire.call(handle, WRITE);
    n.flags.pauseThrows = true;
    expect((await wire.pause(handle)).error?.code).toBe(-32603);
    await expect(wire.resume(runId)).rejects.toMatchObject({ code: "dispatch.not_paused" });
  });

  test("a request that breaks the IPC spec is not sent", async () => {
    const n = await setup();
    const wire = n.connect();
    const sent = wire.conn.start(request({ tier: "huge" as never, scope: scope() }));
    await expect(sent).rejects.toMatchObject({ code: "dispatch.invalid_request" });
    expect(wire.received).toEqual([]);
  });
});

describe("untrusted content and run storage", () => {
  const trusted = { briefTrusted: true } as const;
  test.each([
    ["a brief that nobody vouches for", {}, undefined, true],
    ["a brief of the user", trusted, undefined, false],
    ["a trusted subagent of a marked run", {}, trusted, true],
    ["a trusted subagent of an unmarked run", trusted, trusted, false],
    ["another subagent of an unmarked run", trusted, {}, true],
  ])("C-19 the mark at the start: %s", async (_name, own, child, marked) => {
    const n = await setup();
    const parent = await n.running({}, own);
    let runId = parent.runId;
    if (child) {
      const sub = request({ parentId: parent.runId, ...child });
      runId = (await parent.wire.start(sub)).runId;
    }
    expect(n.dispatch.record(runId)?.untrusted).toBe(marked);
  });

  test.each([
    ["ok", undefined, true],
    ["ok", true, false],
    ["failed", undefined, true],
    ["failed", true, false],
  ] as const)("C-19 a %s result, trusted %p, marks the run: %p", async (status, trusted, marks) => {
    let next: Json = { status, code: "tool_error", ...(trusted && { trusted }) };
    const seen: boolean[] = [];
    const run = async (_args: Json, context: { run: RunRecord }) => {
      seen.push(context.run.untrusted);
      return { content: "synthetic", dataClass: "shareable", ...next };
    };
    const n = await setup({ tools: { [READ]: { run } } });
    const { wire, runId, handle } = await n.running({}, { briefTrusted: true });
    await wire.call(handle, READ);
    expect(n.dispatch.record(runId)?.untrusted).toBe(marks);
    next = { status: "ok", trusted: true };
    await wire.call(handle, READ);
    expect(seen).toEqual([false, marks]);
    expect(n.dispatch.record(runId)?.untrusted).toBe(marks);

    const record = n.dispatch.record(runId) as RunRecord;
    const restored = new Dispatch(n.options);
    restored.restore(record);
    expect(restored.record(runId)?.untrusted).toBe(marks);
  });

  test.each([false, true])("onStart comes before run.start (it throws: %p)", async (throws) => {
    const seen: [string, string, number][] = [];
    let wire: Wire | undefined;
    const n = await setup({
      onStart: (run, brief) => {
        seen.push([run.id, brief, wire?.received.length ?? -1]);
        if (throws) fail();
      },
    });
    wire = n.connect();
    if (throws) {
      // A run.start that goes out is never answered here, so do not wait for it.
      const sent = wire.conn.start(request()).then(String, (e: Error) => e.message);
      const got = await Promise.race([sent, settle().then(() => "sent")]);
      expect(got).toBe("synthetic host failure");
      expect(wire.received).toEqual([]);
      expect(n.dispatch.record(seen[0]?.[0] ?? "")).toBeUndefined();
    } else await wire.start();
    expect(seen).toEqual([[expect.any(String), request().brief, 0]]);
  });
});

/**
 * Lets the sockets and every settled promise run. bun test fails a test on an uncaught error or an unhandled
 * rejection, so this also brings those inside the test that causes them.
 */
const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve));
};
/** A node whose `query` stays open until `release`. */
async function held(content: unknown = "synthetic") {
  const gate = Promise.withResolvers<void>();
  const run = () => gate.promise.then(() => ({ status: "ok", content, dataClass: "shareable" }));
  return { n: await setup({ tools: { [READ]: { run } } }), release: () => gate.resolve() };
}
const fail = () => {
  throw new Error("synthetic host failure");
};
const codeOf = (sent: Promise<unknown>) => sent.then(String, (e: DispatchError) => e.code);
/** Sends run.start, or pauses a run and sends run.resume, and leaves it unanswered. */
async function unanswered(wire: Wire, method: string) {
  let sent: Promise<unknown>;
  if (method === "run.start") sent = codeOf(wire.conn.start(request()));
  else {
    const { runId, handle } = await wire.start();
    await pause(wire, handle);
    const how = { approvalId: newId(), callHash: `sha256:${"0".repeat(64)}`, state: "s" };
    sent = codeOf(wire.conn.resume(runId, { ...how, decision: "approved" }));
  }
  const { id, params } = await wire.hostRequest();
  await pause(wire, params.handle);
  return { sent, id: id as number, runId: params.run_id as string };
}
const refuse = (wire: Wire, id: number) =>
  wire.send({ jsonrpc: "2.0", id, error: { code: -32603, message: "Synthetic refusal" } });

describe("review findings", () => {
  test.each([
    ["an error reply", "run.start"],
    ["an error reply", "run.resume"],
    ["the socket closing", "run.start"],
    ["the socket closing", "run.resume"],
  ])(
    "C-09 a late answer from one agentd does not touch a run that another holds: %s to %s",
    async (how, method) => {
      const n = await setup();
      const a = n.connect();
      const late = await unanswered(a, method);
      const b = n.connect();
      const { handle } = await b.resume(late.runId);
      if (how === "an error reply") refuse(a, late.id);
      else a.socket.destroy();
      await late.sent;
      expect(await b.call(handle, READ)).toMatchObject(OK);
      expect(n.ended).toEqual([]);
    },
  );

  test("a run that paused before run.start was answered stays paused on close", async () => {
    const n = await setup();
    const a = n.connect();
    const { sent, runId } = await unanswered(a, "run.start");
    a.conn.close();
    await sent;
    await n.connect().resume(runId);
    expect(n.ended).toEqual([]);
  });

  test.each([false, true])("an onEnd that throws (onFault throws: %p)", async (faultThrows) => {
    const faults: unknown[] = [];
    let ends = 0;
    const n = await setup({
      onEnd: () => void (ends++ === 0 && fail()),
      onFault: (error) => {
        faults.push(error);
        if (faultThrows) fail();
      },
    });
    const { wire } = await n.running();
    await wire.start();
    wire.socket.destroy();
    await settle();
    expect(ends).toBe(2);
    expect(faults).toHaveLength(1);
  });

  test.each(["onCount", "approvals"])("an onFault that throws after %s threw", async (broken) => {
    const n = await setup({ onFault: fail, ...(broken === "onCount" && { onCount: fail }) });
    const { wire, handle, runId } = await n.running();
    if (broken === "onCount") {
      const child = await wire.start(request({ parentId: runId }));
      const run = await n.gate(wire, child.handle);
      await pause(wire, handle);
      expect(run.begin(true)).toBeUndefined();
      expect((await wire.call(child.handle, READ)).code).toBe("handle_expired");
    } else {
      const { resolve } = n.approvals;
      n.approvals.resolve = fail;
      expect((await wire.call(handle, READ)).error?.code).toBe(-32603);
      n.approvals.resolve = resolve;
      await settle();
      expect(await wire.call(handle, READ)).toMatchObject(OK);
    }
    await settle();
  });

  test("C-04 a child's final mark reaches onEnd", async () => {
    const n = await setup({ tools: { [WRITE]: { risk: "draft" } } });
    const parent = await n.running();
    const child = await parent.wire.start(request({ parentId: parent.runId }));
    await n.model(parent.wire, child.handle);
    await parent.wire.call(child.handle, WRITE);
    await parent.wire.finish(child.handle);
    const final = { id: child.runId, mark: "local_only", turns: 1, spent: 0.25 };
    expect(n.finals).toMatchObject([final]);
  });

  type Running = Awaited<ReturnType<Node["running"]>> & { n: Node };
  const overs: [string, boolean, (run: Running) => unknown][] = [
    ["expire", true, ({ n, runId }) => n.dispatch.expire(runId)],
    ["run.finish", true, ({ wire, handle }) => wire.finish(handle)],
    [
      "resume on another connection",
      true,
      async ({ n, wire, runId, handle }) => {
        await pause(wire, handle);
        await n.connect().resume(runId);
      },
    ],
    ["a mere cancel", false, ({ wire, runId }) => wire.accept(wire.conn.cancel(runId, "user"))],
  ];
  test.each(overs)("a result after %s, withheld: %p", async (_how, withheld, end) => {
    const { n, release } = await held();
    const run = await n.running();
    const params = { handle: run.handle, call_id: newId(), tool: READ, args: {} };
    run.wire.post("tool.call", params, 90);
    expect(n.ran).toHaveLength(1);
    await end({ n, ...run });
    release();
    const result = await run.wire.answer();
    if (withheld) noContent(result);
    else expect(result).toMatchObject({ ...OK, content: "synthetic" });
  });

  test("a socket that is already destroyed refuses start", async () => {
    const n = await setup();
    const socket = new Duplex({ read() {}, write: (_chunk, _encoding, done) => done() });
    socket.destroy();
    await settle();
    const sent = codeOf(n.dispatch.connect(socket).start(request()));
    expect(await Promise.race([sent, settle().then(() => "hung")])).toBe("dispatch.closed");
  });

  const big = "a".repeat(MAX_CALL_BYTES);
  test.each([
    ["a tool.call", (w: Wire, h: string) => w.call(h, READ, { q: big }), failed("invalid_args")],
    ["a forged tool.call", (w: Wire) => w.call(FORGED, READ, { q: big }), denied("handle_invalid")],
    ["a run.pause", (w: Wire, h: string) => w.pause(h, big), { status: "ack" }],
  ])("%s of over 1 MiB", async (_name, send, expected) => {
    const n = await setup();
    const { wire, handle } = await n.running();
    expect(await send(wire, handle)).toMatchObject(expected);
    expect(n.ran).toEqual([]);
  });

  test("the 65th open request is busy until one has finished", async () => {
    const { n, release } = await held();
    const { wire, handle } = await n.running();
    const params = () => ({ handle, call_id: newId(), tool: READ, args: {} });
    for (let id = 1; id <= 65; id++) wire.post("tool.call", params(), id + 100);
    const busy = { id: 165, error: { code: -32000, hn_code: "IPC_BUSY" } };
    expect(await wire.answer()).toMatchObject(busy);
    release();
    for (let i = 0; i < 64; i++) expect(await wire.answer()).toMatchObject(OK);
    expect(await wire.call(handle, READ)).toMatchObject(OK);
  });

  test("an agentd that does not read is closed", async () => {
    const content = "a".repeat(MAX_FRAME_BYTES - 2048);
    const run = async () => ({ status: "ok", content, dataClass: "shareable" });
    const n = await setup({ tools: { [READ]: { run } } });
    let first = "";
    // The write of the first frame never completes, so everything after it waits.
    const socket = new Duplex({
      read() {},
      write: (chunk) => {
        first ||= String(chunk);
      },
    });
    const sent = n.dispatch.connect(socket).start(request());
    const { id, params } = JSON.parse(first);
    const push = (body: Json) => socket.push(`${JSON.stringify({ jsonrpc: "2.0", ...body })}\n`);
    push({ id, result: { status: "ack" } });
    await sent;
    for (let call = 1; call <= 5; call++) {
      expect(socket.destroyed).toBe(false);
      const args = { handle: params.handle, call_id: newId(), tool: READ, args: {} };
      push({ id: call, method: "tool.call", params: args });
      await settle();
    }
    expect(socket.destroyed).toBe(true);
  });

  test("a parent on another connection is unknown to start and resume", async () => {
    const n = await setup();
    const parent = await n.running();
    const child = await parent.wire.start(request({ parentId: parent.runId }));
    await pause(parent.wire, child.handle);
    const other = n.connect();
    const unknown = { code: "dispatch.unknown_run" };
    const started = other.conn.start(request({ parentId: parent.runId }));
    await expect(started).rejects.toMatchObject(unknown);
    await expect(other.resume(child.runId)).rejects.toMatchObject(unknown);
  });

  test("close() while a call is in flight lets nothing escape", async () => {
    const { n, release } = await held();
    const { wire, handle } = await n.running();
    wire.post("tool.call", { handle, call_id: newId(), tool: READ, args: {} });
    wire.conn.close();
    release();
    await wire.closed;
    await settle();
    expect(n.ran).toHaveLength(1);
  });
});
