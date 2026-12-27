import { describe, expect, test } from "bun:test";
import { CoreToolName, DataClass, type LogEvent, RiskClass } from "@hn/spec-schema";
import { createRng, readRepoFile } from "@hn/testkit";
import { parseToolName } from "@hn/validate";
import { MAX_ANSWER_BYTES } from "../../harness/dispatch/answer";
import {
  type Dispatch,
  MAX_OPEN_APPROVALS,
  MAX_SUBAGENTS,
  type RunRequest,
  type ToolContext,
  type ToolResult,
} from "../../harness/dispatch/index";
import {
  type Frame,
  type Json,
  newId,
  READ,
  request,
  type SetupOptions,
  scope,
  setup,
  stamp,
  type Wire,
} from "../../harness/dispatch/setup.bun.test";
import { MAX_LINES, MAX_TEXT, Memory, memoryProjector } from "../../harness/memory/index";
import { isGranted, type RunScope } from "../../harness/permissions/scope";
import { runProjector, Sessions } from "../../harness/sessions/index";
import { nodeTools } from "./index";

const BRIEF = "Find synthetic opening hours for the example persona.";
const TOOLS = ["memory", "run_subagent", READ];
const definition = (tier: RunRequest["tier"], over: Parameters<typeof scope>[0] = {}) => ({
  tier,
  scope: scope({ tools: TOOLS, ...over }),
});
const AGENTS: Record<string, ReturnType<typeof definition>> = {
  researcher: definition("large", { tools: ["memory", "run_subagent", READ, "not_granted"] }),
  echo: definition("inherit"),
  public_only: definition("small", { dataClearance: "shareable" }),
  planner: definition("small"),
  talker: definition("small"),
  unknown_form: definition("small"),
};
/** What these agents must answer with. */
const OUTPUTS: Record<string, string> = {
  planner: "core.Proposal",
  talker: "core.TurnResult",
  unknown_form: "core.PackDraft",
};

/** A hostd with the node tools next to the setup's own, over real Sessions and Memory. */
async function node(options: SetupOptions = {}) {
  let memory!: Memory;
  const n = await setup(options, {
    projectors: [memoryProjector, runProjector],
    dispatch: (all, on) => {
      memory = new Memory({ ...on, stamp });
      const tools = nodeTools({ memory, store: on.store, agent: (id) => AGENTS[id] });
      // The setup's stubs win: its READ is a fake "query". records.bun.test.ts tests the real one.
      const dispatch = { ...all, tools: new Map([...tools, ...all.tools]) };
      return new Sessions({ ...on, stamp, dispatch }).dispatch;
    },
  });
  for (const id of Object.keys(AGENTS)) {
    const prompt = `You are the synthetic agent ${id}.`;
    const outputSchema = OUTPUTS[id];
    const body = { prompt, ...(outputSchema && { outputSchema }) };
    n.activate("agent", body, { id, author: "vendor" });
  }
  /** A trusted run, so that whatever marks it later shows. */
  const main = (granted: Parameters<typeof scope>[0] = {}, over: Partial<RunRequest> = {}) =>
    n.running({ tools: TOOLS, ...granted }, { briefTrusted: true, ...over });
  const events = (): LogEvent[] =>
    n.store.all("SELECT body FROM event ORDER BY seq").map((r) => JSON.parse(String(r.body)));
  const untrusted = (runId: string) => n.dispatch.record(runId)?.untrusted;
  return { ...n, memory, main, events, untrusted };
}
type Run = { wire: Wire; handle: string; runId: string };
const remember = ({ wire, handle }: Omit<Run, "runId">, args: Json) =>
  wire.call(handle, "memory", args);

/** The id of the parent's open run_subagent call. */
const CALL = 100;
async function answerTo(wire: Wire, id: number): Promise<Frame> {
  let frame = await wire.next();
  while (frame.method !== undefined || frame.id !== id) frame = await wire.next();
  return frame.result ?? frame;
}
/** Calls run_subagent and gives the run.start that must come before any answer. */
const ASK = { agent: "researcher", brief: BRIEF };
async function delegate({ wire, handle }: Run, args: Json = ASK, id = CALL) {
  wire.post("tool.call", { handle, call_id: newId(), tool: "run_subagent", args }, id);
  const frame = await wire.next();
  expect(frame).toMatchObject({ method: "run.start" });
  return frame;
}
async function spawned(parent: Run, id = CALL, agent = ASK.agent) {
  const frame = await delegate(parent, { ...ASK, agent }, id);
  parent.wire.ack(frame.id);
  return { wire: parent.wire, handle: frame.params.handle, runId: frame.params.run_id } as Run;
}
const refuse = (wire: Wire, id: number) => {
  const error = { code: -32603, message: "Synthetic refusal", hn_code: "IPC_INTERNAL" };
  wire.send({ jsonrpc: "2.0", id, error });
};
const finish = ({ wire, handle }: Run, end: Json = { outcome: "completed" }) =>
  wire.post("run.finish", { handle, ...end }, CALL + 1);
/** READ then gives something private that the host wrote. */
const PRIVATE = {
  [READ]: {
    run: async () => ({ status: "ok", content: null, dataClass: "local_only", trusted: true }),
  },
};

test("C-14 the table has the tools that work so far, all core names", async () => {
  const { memory, store } = await node();
  const table = nodeTools({ memory, store, agent: () => undefined });
  const names = ["ask_user", "get_entity", "memory", "query", "run_subagent"];
  expect([...table.keys()].sort()).toEqual(names);
  for (const name of table.keys()) {
    expect(parseToolName(name)).toEqual({ tier: "core", name });
    expect(CoreToolName.options as string[]).toContain(name);
  }
  expect(table.get("memory")).toMatchObject({ risk: "draft", dataClass: "shareable" });
  for (const name of ["ask_user", "run_subagent", "query", "get_entity"]) {
    expect(table.get(name)).toMatchObject({ risk: "read", dataClass: "shareable" });
  }
});

/** The tool's description and schema, from the spec without what only the spec tools read. */
function ofSpec(name: string) {
  const strip = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(strip);
    if (typeof value !== "object" || value === null) return value;
    const kept = Object.entries(value).filter(([key]) => !key.startsWith("x-hn-"));
    return Object.fromEntries(kept.map(([key, v]) => [key, strip(v)]));
  };
  const file = JSON.parse(readRepoFile(`specs/dist/tool-args-${name}.schema.json`)) as Json;
  const { $schema: _, $id: __, description, ...schema } = file;
  return { description, inputSchema: strip(schema) };
}

test.each([
  ["memory", "memory"],
  ["run_subagent", "run-subagent"],
  ["query", "query"],
  ["get_entity", "get-entity"],
])("C-14 %s is described by its spec in specs/dist", async (tool, spec) => {
  const n = await node();
  const table = nodeTools({ memory: n.memory, store: n.store, agent: () => undefined });
  const expected = ofSpec(spec);
  expect(table.get(tool)).toMatchObject(expected);
  // What agentd gets for these two is in records.bun.test.ts: here the stub "query" wins.
  if (tool === "query" || tool === "get_entity") return;
  const { params } = await n.main();
  const sent = (params.tools as Json[]).find((t) => t.name === tool);
  const { description, inputSchema: input_schema } = expected;
  expect(sent).toEqual({ name: tool, description, input_schema });
});

describe("memory", () => {
  test("M1 demo: a memory write over the wire lands in the event log", async () => {
    const n = await node();
    const run = await n.main();
    const text = "gym is at 15:30 on weekdays";
    const result = await remember(run, { action: "write", text });
    const written = n.events().filter((e) => e.kind === "memory.written");
    expect(written).toHaveLength(1);
    expect(written[0]?.payload).toEqual({ owner: "day_planner", run_id: run.runId, text });
    const id = written[0]?.entity_ref.id as string;
    expect(n.memory.list()).toMatchObject([{ id, state: "active", text }]);
    const content = { id, state: "active" };
    expect(result).toEqual({ status: "ok", content, taint: "shareable" });
    expect(n.untrusted(run.runId)).toBe(false);
  });

  test("view and remove work with the run of the call", async () => {
    const n = await node();
    const run = await n.main();
    n.memory.add("Synthetic user rule.", "local_only");
    const { content } = await remember(run, { action: "write", text: "Synthetic note." });
    const view = await remember(run, { action: "view" });
    const record = n.dispatch.record(run.runId) as NonNullable<ReturnType<Dispatch["record"]>>;
    const expected = n.memory.view(record).content;
    expect(view).toEqual({ status: "ok", content: expected, taint: "local_only" });
    expect(n.untrusted(run.runId)).toBe(false);
    const removed = await remember(run, { action: "remove", id: content.id });
    expect(removed).toEqual({ status: "ok", content: { id: content.id }, taint: "shareable" });
    expect(n.memory.list()).toHaveLength(1);
    expect(n.untrusted(run.runId)).toBe(false);
  });

  test("global writes a candidate of global memory", async () => {
    const n = await node();
    const run = await n.main();
    const result = await remember(run, { action: "write", text: "Synthetic.", global: true });
    expect(result.content).toMatchObject({ state: "candidate" });
    expect(n.memory.list()).toMatchObject([{ owner: null, state: "candidate" }]);
  });

  test.each<[string, Json]>([
    ["no action", {}],
    ["an unknown action", { action: "promote" }],
    ["write without text", { action: "write" }],
    ["remove without id", { action: "remove" }],
    ["an unknown key", { action: "write", text: "x", owner: "coach" }],
    ["text on view", { action: "view", text: "x" }],
    ["id on write", { action: "write", text: "x", id: "x" }],
    ["global on remove", { action: "remove", id: "x", global: true }],
    ["a number as text", { action: "write", text: 1 }],
    ["a string as global", { action: "write", text: "x", global: "true" }],
    ["a number as id", { action: "remove", id: 1 }],
    ["an empty text", { action: "write", text: "" }],
    ["a text that is too long", { action: "write", text: "a".repeat(MAX_TEXT + 1) }],
  ])("invalid arguments: %s", async (_name, args) => {
    const n = await node();
    const run = await n.main();
    expect(await remember(run, args)).toMatchObject({ status: "failed", code: "invalid_args" });
    expect(n.memory.list()).toEqual([]);
    expect(n.untrusted(run.runId)).toBe(false);
  });

  const full = Array(MAX_LINES).fill("x").join("\n");
  test.each<[string, Json, string]>([
    // Blank text passes the tool's schema, so it is Memory that refuses it.
    ["memory.invalid_text", { action: "write", text: "   " }, "invalid_args"],
    ["memory.not_found", { action: "remove", id: newId() }, "invalid_args"],
    ["memory.full", { action: "write", text: "one more" }, "tool_error"],
  ])("C-19 %s is the host's own answer and does not mark the run", async (error, args, code) => {
    const n = await node();
    const run = await n.main();
    if (error === "memory.full") await remember(run, { action: "write", text: full });
    const before = n.memory.list();
    const result = await remember(run, args);
    expect(result).toEqual({ status: "failed", code, content: { error }, taint: "shareable" });
    expect(n.memory.list()).toEqual(before);
    expect(n.untrusted(run.runId)).toBe(false);
  });

  const deny = { rules: [{ effect: "deny", tools: ["memory"] }] };
  test.each([
    ["C-10 a tool outside the scope", "scope_denied"],
    ["C-10 an expired handle", "handle_expired"],
    ["C-10 a forged handle", "handle_invalid"],
    ["C-12 a deny permission", "rule_denied"],
  ])("%s writes nothing", async (_name, code) => {
    const n = await node();
    const run = await n.main(code === "scope_denied" ? { tools: [READ] } : {});
    if (code === "handle_expired") n.dispatch.expire(run.runId);
    if (code === "handle_invalid") run.handle = `rh_${"z".repeat(22)}`;
    if (code === "rule_denied") n.activate("permission", deny);
    const result = await remember(run, { action: "write", text: "Synthetic." });
    expect(result).toEqual({ status: "denied", code });
    expect(n.events().filter((e) => e.kind.startsWith("memory."))).toEqual([]);
  });
});

describe("run_subagent", () => {
  test.each([
    ["researcher", "large"],
    ["echo", "small"],
  ])("C-11 C-19 run.start of %s has tier %s and the shared tools", async (agent, tier) => {
    const n = await node();
    const parent = await n.main({}, { briefClass: "pseudonymizable" });
    const frame = await delegate(parent, { agent, brief: BRIEF });
    const { params } = frame;
    expect(params).toMatchObject({ agent, tier, brief: BRIEF, parent_run_id: parent.runId });
    const names = (params.tools as { name: string }[]).map((t) => t.name);
    expect(names.sort()).toEqual([...TOOLS].sort());
    expect(params).toMatchObject({
      instructions: `You are the synthetic agent ${agent}.`,
      job: "subagent_default",
      brief_trusted: true,
    });
    expect(n.dispatch.record(params.run_id)).toMatchObject({
      parentId: parent.runId,
      mark: "pseudonymizable",
      untrusted: true,
    });
    parent.wire.ack(frame.id);
    finish({ ...parent, handle: params.handle });
    await answerTo(parent.wire, CALL);
  });

  const summary = "Synthetic summary.";
  const failure = { outcome: "failed", error_code: "MAX_TURNS" };
  const failed = (content: Json) => ({ status: "failed", code: "tool_error", content });
  test.each<[string, Json, Json]>([
    ["a summary", { outcome: "completed", summary }, { status: "ok", content: { summary } }],
    ["no summary", { outcome: "completed" }, { status: "ok", content: {} }],
    [
      "a proposal, which is dropped",
      { outcome: "completed", summary, proposal: { synthetic: true } },
      { status: "ok", content: { summary } },
    ],
    ["a failure", failure, failed({ error_code: "MAX_TURNS" })],
    [
      "a failure with a summary",
      { ...failure, summary },
      failed({ error_code: "MAX_TURNS", summary }),
    ],
  ])("C-04 C-19 a child ends with %s: final mark, parent untrusted", async (_n, end, answer) => {
    const n = await node({ tools: PRIVATE });
    const parent = await n.main();
    const child = await spawned(parent);
    child.wire.post("tool.call", { handle: child.handle, call_id: newId(), tool: READ, args: {} });
    expect(n.dispatch.record(parent.runId)?.mark).toBe("shareable");
    await child.wire.answer();
    finish(child, end);
    expect(await answerTo(parent.wire, CALL)).toEqual({ ...answer, taint: "local_only" });
    expect(n.dispatch.record(parent.runId)).toMatchObject({ mark: "local_only", untrusted: true });
    const next = await remember(parent, { action: "write", text: "Synthetic." });
    expect(next.content).toMatchObject({ state: "candidate" });
    const ended = n.events().filter((e) => e.kind === "run.ended");
    expect(ended.map((e) => e.entity_ref.id)).toEqual([child.runId]);
  });

  test("C-04 a child that the host ends fails with its mark", async () => {
    const n = await node({ tools: PRIVATE });
    const parent = await n.main();
    const child = await spawned(parent);
    child.wire.post("tool.call", { handle: child.handle, call_id: newId(), tool: READ, args: {} });
    await child.wire.answer();
    n.dispatch.expire(child.runId);
    const result = await answerTo(parent.wire, CALL);
    expect(result).toMatchObject({ status: "failed", code: "tool_error", taint: "local_only" });
    expect(n.untrusted(parent.runId)).toBe(true);
  });

  test("run.start's ack and run.finish in one chunk still give the summary", async () => {
    const n = await node();
    const parent = await n.main();
    const { id, params } = await delegate(parent);
    const done = { handle: params.handle, outcome: "completed", summary };
    const frames = [
      { jsonrpc: "2.0", id, result: { status: "ack" } },
      { jsonrpc: "2.0", id: CALL + 1, method: "run.finish", params: done },
    ];
    parent.wire.write(frames.map((f) => `${JSON.stringify(f)}\n`).join(""));
    const result = await answerTo(parent.wire, CALL);
    expect(result).toMatchObject({ status: "ok", content: { summary } });
  });

  test.each(["finishes", "pauses"])(
    "C-04 C-19 a child that reads, %s and is then refused still marks its parent",
    async (how) => {
      const n = await node({ tools: PRIVATE });
      const parent = await n.main();
      const { id, params } = await delegate(parent);
      const child = { ...parent, handle: params.handle };
      const call = { handle: child.handle, call_id: newId(), tool: READ, args: {} };
      child.wire.post("tool.call", call);
      await child.wire.answer();
      if (how === "finishes") finish(child);
      else await child.wire.pause(child.handle);
      refuse(parent.wire, id);
      expect(await answerTo(parent.wire, CALL)).toMatchObject({ taint: "local_only" });
      expect(n.dispatch.record(parent.runId)).toMatchObject({
        mark: "local_only",
        untrusted: true,
      });
      expect(n.dispatch.size).toBe(1);
    },
  );

  test("C-11 a run has at most MAX_SUBAGENTS at a time", async () => {
    const n = await node();
    const parent = await n.main();
    const children: Run[] = [];
    for (let i = 0; i < MAX_SUBAGENTS; i++) {
      children.push(await spawned(parent, 200 + i));
    }
    const more = () => parent.wire.call(parent.handle, "run_subagent", ASK);
    const content = { error: "too_many_subagents" };
    expect(await more()).toMatchObject({ status: "failed", code: "unavailable", content });
    expect(n.started).toHaveLength(MAX_SUBAGENTS + 1);
    finish(children[0] as Run);
    await answerTo(parent.wire, 200);
    await spawned(parent);
  });

  test("C-11 each subagent uses a turn of its parent, and none starts without one", async () => {
    const n = await node();
    const parent = await n.main();
    const { scope: granted } = n.dispatch.record(parent.runId) as { scope: { maxTurns: number } };
    n.dispatch.spend(parent.runId, { turns: granted.maxTurns - 1, cost: 0 });
    const child = await spawned(parent);
    expect(n.dispatch.record(parent.runId)?.turns).toBe(granted.maxTurns);
    expect(n.dispatch.record(child.runId)?.turns).toBe(0);
    const more = await parent.wire.call(parent.handle, "run_subagent", ASK);
    const content = { error: "out_of_turns" };
    expect(more).toMatchObject({ status: "failed", code: "unavailable", content });
    expect(n.started).toHaveLength(2);
  });

  test("C-11 C-13 a run and its subagents share the limit of open approvals", async () => {
    const n = await node({ tools: { [READ]: { risk: "irreversible" } } });
    const parent = await n.main();
    const child = await spawned(parent);
    const ask = ({ wire, handle }: Run, nr: number) => {
      wire.post("tool.call", { handle, call_id: newId(), tool: READ, args: { nr } });
      return wire.answer();
    };
    for (let i = 0; i < MAX_OPEN_APPROVALS; i++) {
      expect(await ask(i % 2 ? parent : child, i)).toMatchObject({ status: "interrupted" });
    }
    const denied = { status: "denied", code: "budget_exceeded" };
    expect(await ask(parent, 98)).toEqual(denied);
    expect(await ask(child, 99)).toEqual(denied);
    // Another run is not affected.
    expect(await ask(await n.main(), 1)).toMatchObject({ status: "interrupted" });
  });

  test("C-12 a changed child ends on resume, and its waiting parent gets a failed result", async () => {
    const n = await node({ tools: { [READ]: { risk: "irreversible" } } });
    const parent = await n.main();
    const { wire, handle, runId } = await spawned(parent);
    wire.post("tool.call", { handle, call_id: newId(), tool: READ, args: {} });
    const { approval_id, call_hash } = await wire.answer();
    await wire.pause(handle);
    n.agent("researcher", "You find other synthetic facts.", { version: "1.1.0" });
    n.approvals.decide(approval_id, "approved");

    const how = { approvalId: approval_id, callHash: call_hash, state: "synthetic state" };
    const resumed = wire.conn.resume(runId, { ...how, decision: "approved" });
    await expect(resumed).rejects.toMatchObject({ code: "dispatch.agent_changed" });
    const result = await answerTo(wire, CALL);
    expect(result).toMatchObject({ status: "failed", code: "tool_error" });
    expect(n.approvals.get(approval_id)?.state).toBe("closed");
    expect(n.ended.map(([id]) => id)).toEqual([runId]);
    expect(n.dispatch.record(parent.runId)).toBeDefined();
  });

  test("C-13 a child that waits for the user still gives its summary", async () => {
    const n = await node({ tools: { [READ]: { risk: "irreversible" } } });
    const parent = await n.main();
    const { wire, handle, runId } = await spawned(parent);
    const params = { handle, call_id: newId(), tool: READ, args: {} };
    wire.post("tool.call", params);
    const { approval_id } = await wire.answer();
    await wire.pause(handle);
    n.approvals.decide(approval_id, "approved");
    const resumed = await wire.resume(runId, approval_id);
    finish({ ...parent, handle: resumed.handle }, { outcome: "completed", summary });
    expect(await answerTo(wire, CALL)).toMatchObject({ status: "ok", content: { summary } });
  });

  test.each<[string, Json, Json | undefined]>([
    [
      "an agent whose answer nobody can check",
      { agent: "unknown_form", brief: BRIEF },
      { error: "unknown_agent" },
    ],
    ["unknown agent", { agent: "nobody", brief: BRIEF }, { error: "unknown_agent" }],
    [
      "C-04 clearance below the mark",
      { agent: "public_only", brief: BRIEF },
      { error: "above_clearance" },
    ],
    ["no brief", { agent: "researcher" }, undefined],
    ["a number as brief", { agent: "researcher", brief: 1 }, undefined],
    ["an unknown key", { agent: "researcher", brief: BRIEF, tier: "large" }, undefined],
  ])("%s starts no run", async (_name, args, content) => {
    const n = await node();
    const parent = await n.main({}, { briefClass: "pseudonymizable" });
    const result = await parent.wire.call(parent.handle, "run_subagent", args);
    expect(result).toMatchObject({ status: "failed", code: "invalid_args", taint: "shareable" });
    if (content) expect(result).toMatchObject({ content });
    expect(n.untrusted(parent.runId)).toBe(false);
    expect(n.started).toHaveLength(1);
  });

  test("C-04 a parent marked above its own clearance starts no run", async () => {
    const n = await node({ tools: PRIVATE });
    // The definition may see local_only, the parent may not: its result is withheld, but the mark rises.
    const parent = await n.main({ dataClearance: "pseudonymizable" });
    const read = await parent.wire.call(parent.handle, READ, {});
    expect(read).toMatchObject({ status: "failed", code: "tool_error", taint: "local_only" });
    const params = { handle: parent.handle, call_id: newId(), tool: "run_subagent", args: ASK };
    parent.wire.post("tool.call", params, CALL);
    const content = { error: "above_clearance" };
    expect(await parent.wire.next()).toMatchObject({
      id: CALL,
      result: { status: "failed", code: "invalid_args", content },
    });
    expect(n.started).toHaveLength(1);
  });

  test("C-11 a subagent cannot call run_subagent", async () => {
    const n = await node();
    const child = await spawned(await n.main());
    const args = { agent: "researcher", brief: BRIEF };
    child.wire.post("tool.call", {
      handle: child.handle,
      call_id: newId(),
      tool: "run_subagent",
      args,
    });
    expect(await child.wire.answer()).toEqual({ status: "denied", code: "depth_exceeded" });
    expect(n.started).toHaveLength(2);
    finish(child);
    await answerTo(child.wire, CALL);
  });

  test("a parent that expires meanwhile takes the child with it, and nothing hangs", async () => {
    const n = await node();
    const parent = await n.main();
    const child = await spawned(parent);
    n.dispatch.expire(parent.runId);
    const result = await answerTo(parent.wire, CALL);
    expect(result).toMatchObject({ status: "failed", code: "tool_error" });
    expect(n.ended.map(([id]) => id).sort()).toEqual([parent.runId, child.runId].sort());
    expect(n.dispatch.size).toBe(0);
  });
});

describe("the answer of a subagent with an outputSchema (ADR-0049)", () => {
  const reason = "The synthetic persona asked for it.";
  const proposal = {
    summary: "One synthetic task.",
    changes: [
      {
        op: "create",
        type: "task",
        fields: { title: "Synthetic task", kind: "task", status: "todo" },
        reason,
        based_on: [],
      },
    ],
  };
  const wrong = { ...proposal, changes: [{ ...proposal.changes[0], fields: { titel: "x" } }] };
  const done = (more: Json = {}) => ({ outcome: "completed", ...more });
  /** A parent with an open call to `agent`, whose run is accepted. */
  async function typed(agent = "planner", options: SetupOptions = {}) {
    const n = await node(options);
    const parent = await n.main();
    const child = await spawned(parent, CALL, agent);
    /** agentd's run.finish and what hostd says to it. The parent's result comes first, so it is kept. */
    const got: Record<number, Frame> = {};
    const say = async (end: Json) => {
      finish(child, end);
      while (!got[CALL + 1]) {
        const frame = await child.wire.next();
        got[frame.id] = frame.result ?? frame;
      }
      const answer = got[CALL + 1];
      delete got[CALL + 1];
      return answer;
    };
    const result = async () => got[CALL] ?? (await answerTo(parent.wire, CALL));
    return { n, parent, child, say, result };
  }
  const refused = (errors: unknown) => ({
    status: "failed",
    code: "invalid_args",
    content: { errors },
    taint: "shareable",
  });

  test("the child gets the schema, without our marks, and the main agent gets none", async () => {
    const n = await node();
    const parent = await n.running({ tools: TOOLS }, { agent: "planner" });
    expect(parent.params).not.toHaveProperty("output_schema");
    const { params } = await delegate(parent, { ...ASK, agent: "planner" });
    const {
      $schema: _,
      $id: __,
      ...schema
    } = JSON.parse(readRepoFile("specs/dist/proposal.schema.json")) as Json;
    expect(Object.keys(params.output_schema)).toEqual(
      Object.keys(schema).filter((key) => !key.startsWith("x-hn-")),
    );
    expect(params.output_schema.required).toEqual(["summary", "changes"]);
    expect(JSON.stringify(params.output_schema)).not.toContain('"x-hn-');
  });

  test("C-19 a valid Proposal reaches the parent as untrusted data and changes nothing", async () => {
    const { n, parent, child, say, result } = await typed();
    const before = n.store.all("SELECT * FROM entity");
    expect(await say(done({ proposal, summary: "Not what was checked." }))).toEqual({
      status: "ack",
    });
    expect(await result()).toEqual({ status: "ok", content: proposal, taint: "shareable" });
    // C-19: from now on what the parent writes is a candidate.
    expect(n.untrusted(parent.runId)).toBe(true);
    expect(n.store.all("SELECT * FROM entity")).toEqual(before);
    const ended = n.events().find((e) => e.kind === "run.ended");
    expect(ended?.entity_ref.id).toBe(child.runId);
    expect(ended?.payload).toMatchObject({ outcome: "completed", summary: proposal.summary });
    expect(n.approvals.pending()).toEqual([]);
  });

  test("a wrong answer comes back with its errors once, and the next one counts", async () => {
    const { say, result, n, child } = await typed();
    const answer = await say(done({ proposal: wrong }));
    const { errors } = answer.content as { errors: { path: string }[] };
    expect(answer).toEqual(refused(errors));
    const paths = errors.map(({ path }) => path);
    expect(paths).toContain("changes.0.fields.titel");
    // The run goes on under the same handle.
    expect(await child.wire.call(child.handle, READ, {})).toMatchObject({ status: "ok" });
    expect(n.finals).toEqual([]);
    expect(await say(done({ proposal }))).toEqual({ status: "ack" });
    expect(await result()).toMatchObject({ status: "ok", content: proposal });
  });

  test.each<[string, Json, string]>([
    ["text", { summary: "Synthetic text." }, "not_a_json_object"],
    ["nothing", {}, "not_a_json_object"],
    ["too much", { proposal: { summary: "x".repeat(MAX_ANSWER_BYTES) } }, "too_large"],
  ])("%s is no Proposal, and the second wrong answer ends the run", async (_name, more, code) => {
    const { say, result, child, n } = await typed();
    expect(await say(done(more))).toEqual(refused([{ code, path: "" }]));
    expect(await say(done(more))).toEqual({ status: "ack" });
    const content = { error_code: "ANSWER_INVALID" };
    expect(await result()).toMatchObject({ status: "failed", code: "tool_error", content });
    expect(await child.wire.call(child.handle, READ, {})).toEqual({
      status: "denied",
      code: "handle_expired",
    });
    expect(n.finals).toHaveLength(1);
  });

  test("C-04 the errors carry the mark of the run", async () => {
    const { say, child } = await typed("planner", { tools: PRIVATE });
    await child.wire.call(child.handle, READ, {});
    expect(await say(done())).toMatchObject({ status: "failed", taint: "local_only" });
  });

  test.each(["paused", "cancelled"])("a %s run gets no second try", async (state) => {
    const tools = { [READ]: { risk: "irreversible" } };
    const { say, child, result } = await typed("planner", { tools });
    if (state === "paused") {
      await child.wire.call(child.handle, READ, {});
      expect(await child.wire.pause(child.handle)).toEqual({ status: "ack" });
    } else await child.wire.accept(child.wire.conn.cancel(child.runId, "user"));
    expect(await say(done())).toEqual({ status: "ack" });
    expect(await result()).toMatchObject({ content: { error_code: "ANSWER_INVALID" } });
  });

  test("the errors are short, whatever the answer holds", async () => {
    const { say } = await typed();
    const names = Array.from({ length: 50 }, (_, i) => `${i}`.padEnd(1000, "x"));
    const fields = Object.fromEntries(names.map((name) => [name, 1]));
    const long = { ...proposal, changes: [{ ...proposal.changes[0], fields }] };
    const answer = await say(done({ proposal: long }));
    expect(answer.content.errors).toHaveLength(20);
    expect(JSON.stringify(answer).length).toBeLessThan(6000);
  });

  test("a run that was paused after a refusal gets no other try", async () => {
    const { n, say, child, result } = await typed("planner", {
      tools: { [READ]: { risk: "irreversible" } },
    });
    expect(await say(done())).toMatchObject({ status: "failed" });
    const { approval_id } = await child.wire.call(child.handle, READ, {});
    await child.wire.pause(child.handle);
    n.approvals.decide(approval_id, "approved");
    const resumed = await child.wire.resume(child.runId, approval_id);
    expect(resumed).toHaveProperty("output_schema");
    child.handle = resumed.handle;
    expect(await say(done())).toEqual({ status: "ack" });
    expect(await result()).toMatchObject({ content: { error_code: "ANSWER_INVALID" } });
  });

  test("a failure is not checked, and its text and proposal go nowhere", async () => {
    const { say, result } = await typed();
    const end = {
      outcome: "failed",
      error_code: "MAX_TURNS",
      summary: "Synthetic.",
      proposal: wrong,
    };
    expect(await say(end)).toEqual({ status: "ack" });
    expect(await result()).toEqual({
      status: "failed",
      code: "tool_error",
      content: { error_code: "MAX_TURNS" },
      taint: "shareable",
    });
  });

  test("a TurnResult can be plain text, which rests on no record", async () => {
    const text = "Synthetic answer.";
    const plain = await typed("talker");
    await plain.say(done({ summary: text }));
    expect(await plain.result()).toMatchObject({ status: "ok", content: { text, based_on: [] } });
    const typedOne = await typed("talker");
    const answer = { text, based_on: [newId()] };
    await typedOne.say(done({ proposal: answer }));
    expect(await typedOne.result()).toMatchObject({ status: "ok", content: answer });
  });
});

test("C-11 a subagent never gets more than its parent has, and starts nobody", async () => {
  const rng = createRng("child grants");
  const n = await node();
  const some = <T>(all: readonly T[]) => all.filter(() => rng.pick([true, false]));
  const NAMES = ["memory", READ, "mcp__notes__*", "mcp__notes__create_page", "pack__a__x"];
  const random = () =>
    scope({
      tools: ["run_subagent", ...some(NAMES)],
      disallowedTools: some(["mcp__notes__create_page", "pack__a__*"]),
      dataClearance: rng.pick(DataClass.options),
      riskCeiling: rng.pick(RiskClass.options),
      maxTurns: rng.int(1, 9),
      maxBudget: rng.int(0, 9) / 4,
      spawnDepth: rng.int(0, 3),
    });
  const rank = <T>(all: readonly T[], value: T) => all.indexOf(value);
  let started = 0;
  for (let i = 0; i < 200; i++) {
    AGENTS.random = { tier: "small", scope: random() };
    if (i === 0) n.agent("random", "You are a random synthetic agent.");
    const asked = { ...random(), riskCeiling: rng.pick(RiskClass.options) };
    const parent = await n.running(asked, { briefTrusted: true });
    const spent = { turns: rng.int(0, asked.maxTurns), cost: rng.int(0, 4) / 8 };
    n.dispatch.spend(parent.runId, spent);
    const args = { agent: "random", brief: BRIEF };
    const params = { handle: parent.handle, call_id: newId(), tool: "run_subagent", args };
    parent.wire.post("tool.call", params, CALL);
    const frame = await parent.wire.next();
    if (frame.method !== "run.start") {
      expect(["denied", "failed"]).toContain(frame.result.status);
      continue;
    }
    started++;
    const own = n.dispatch.record(parent.runId)?.scope as RunScope;
    const child = n.dispatch.record(frame.params.run_id)?.scope as RunScope;
    for (const tool of [...NAMES.filter((name) => !name.endsWith("*")), "mcp__notes__read"]) {
      if (isGranted(child, tool))
        expect({ tool, ok: isGranted(own, tool) }).toEqual({ tool, ok: true });
    }
    expect(rank(DataClass.options, child.dataClearance)).toBeGreaterThanOrEqual(
      rank(DataClass.options, own.dataClearance),
    );
    expect(rank(RiskClass.options, child.riskCeiling)).toBeLessThanOrEqual(
      rank(RiskClass.options, own.riskCeiling),
    );
    expect(child.maxTurns).toBeLessThanOrEqual(own.maxTurns - spent.turns);
    expect(child.maxBudget).toBeLessThanOrEqual(own.maxBudget - spent.cost);
    expect(child.spawnDepth).toBe(0);
    expect(frame.params).not.toHaveProperty("agents");
    parent.wire.ack(frame.id);
    const more = { handle: frame.params.handle, call_id: newId(), tool: "run_subagent", args };
    parent.wire.post("tool.call", more, CALL + 1);
    expect(await answerTo(parent.wire, CALL + 1)).toMatchObject({ status: "denied" });
  }
  delete AGENTS.random;
  expect(started).toBeGreaterThan(20);
}, 60_000);

describe("ToolContext.spawn", () => {
  /** READ spawns, and keeps what it got. */
  async function spawner(options: SetupOptions = {}) {
    const got: Promise<unknown>[] = [];
    const run = async (_args: Json, context: ToolContext): Promise<ToolResult> => {
      const { parentId: _, briefTrusted: __, ...sub } = request({ agent: "researcher" });
      const spawning = context.spawn(sub);
      got.push(spawning);
      await spawning.catch(() => {});
      return { status: "ok", content: null, dataClass: "shareable" };
    };
    const n = await node({ ...options, tools: { [READ]: { run } } });
    const parent = await n.main();
    const { wire, handle } = parent;
    wire.post("tool.call", { handle, call_id: newId(), tool: READ, args: {} }, CALL);
    const start = await wire.next();
    expect(start).toMatchObject({ method: "run.start" });
    return { n, parent, start, got };
  }
  const child = ({ wire }: Run, { params }: Frame) => ({
    wire,
    handle: params.handle,
    runId: params.run_id,
  });

  test("resolves with the record and end that onEnd got", async () => {
    const { n, parent, start, got } = await spawner();
    parent.wire.ack(start.id);
    finish(child(parent, start), { outcome: "completed", summary: "Synthetic summary." });
    await answerTo(parent.wire, CALL);
    expect(n.finals).toMatchObject([{ id: start.params.run_id, parentId: parent.runId }]);
    expect(await got[0]).toEqual({ run: n.finals[0], end: n.ended[0]?.[1] });
  });

  test("gives an end by the host when onEnd throws", async () => {
    const onEnd = () => {
      throw new Error("synthetic disk failure");
    };
    const { parent, start, got } = await spawner({ onEnd });
    parent.wire.ack(start.id);
    finish(child(parent, start));
    await answerTo(parent.wire, CALL);
    expect(await got[0]).toMatchObject({ run: { id: start.params.run_id }, end: { by: "host" } });
  });

  test("gives an end by the host when agentd refuses the start", async () => {
    const { parent, start, got } = await spawner();
    refuse(parent.wire, start.id);
    await answerTo(parent.wire, CALL);
    expect(await got[0]).toMatchObject({ run: { id: start.params.run_id }, end: { by: "host" } });
  });

  test("C-12 a run that cannot be stored does not start, and the fault is reported", async () => {
    const fault = new Error("synthetic disk failure");
    const faults: unknown[] = [];
    const onStart = ({ parentId }: { parentId?: string }) => {
      if (parentId) throw fault;
    };
    const n = await node({ onStart, onFault: (e) => faults.push(e) });
    const { wire, handle } = await n.main();
    const result = await wire.call(handle, "run_subagent", ASK);
    expect(result).toMatchObject({ status: "failed", code: "tool_error" });
    expect(faults).toEqual([fault]);
    expect(n.dispatch.size).toBe(1);
  });
});
