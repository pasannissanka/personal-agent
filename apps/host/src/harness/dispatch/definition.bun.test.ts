/** What a run.start and a run.resume say about the agent (ADR-0044). */
import { describe, expect, test } from "bun:test";
import type { DataClass } from "@hn/spec-schema";
import { readFixtureJson } from "@hn/testkit";
import type { DispatchError, RunRequest } from "./index";
import {
  describeTool,
  type Frame,
  type Json,
  type Node,
  newId,
  READ,
  RUN,
  request,
  setup,
  type Wire,
  WRITE,
} from "./setup.bun.test";

const DRAFT = readFixtureJson("model-routing/v0/valid/draft.json") as typeof RUN;
const PACK = "pack__planner__digest";
const OTHER_PROMPT = "You plan other synthetic days.";
const T = { briefTrusted: true } as const;

const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve));
};
/** The code that `sending` is refused with, or "sent" when it waits for agentd instead. */
const outcome = (sending: Promise<unknown>) =>
  Promise.race([
    sending.then(
      () => "accepted",
      (e: DispatchError) => e.code ?? "rejected",
    ),
    settle().then(() => "sent"),
  ]);
const asTool = (name: string) => {
  const { description, inputSchema } = describeTool(name);
  return { name, description, input_schema: inputSchema };
};
const hashOf = (n: Node, ref: string) => n.registry.get(ref)?.content_hash as string;

describe("the definition in run.start", () => {
  test("C-12 run.start carries the agent's prompt, job, turn limit, tools and the routing", async () => {
    const n = await setup();
    const { runId, handle, params } = await n.running();
    expect(params).toEqual({
      handle,
      run_id: runId,
      agent: "day_planner",
      harness: RUN.harness,
      instructions: RUN.instructions,
      started: { at: "2026-01-01T00:00:00+00:00", time_zone: "Etc/UTC" },
      job: "main_agent",
      tier: "small",
      max_turns: 10,
      tools: [asTool(READ), asTool(WRITE)],
      routing: RUN.routing,
      brief: request().brief,
      brief_trusted: false,
    });
  });

  test("C-11 a subagent has the job subagent_default and its own turn limit", async () => {
    const n = await setup();
    n.agent("researcher", OTHER_PROMPT);
    const parent = await n.running();
    n.dispatch.spend(parent.runId, { turns: 3, cost: 0 });
    const sub = request({ parentId: parent.runId, agent: "researcher" });
    const { params } = await parent.wire.start(sub);
    expect(params).toMatchObject({
      instructions: OTHER_PROMPT,
      job: "subagent_default",
      max_turns: 7,
      routing: RUN.routing,
      parent_run_id: parent.runId,
    });
  });

  test.each<[string, Partial<RunRequest["scope"]>, string[]]>([
    ["a denied tool", { tools: ["*"], disallowedTools: [WRITE, PACK] }, [READ]],
    ["no tool", { tools: [] }, []],
    ["a pack tool alone", { tools: [PACK] }, [PACK]],
  ])("C-10 the tools are only those of the scope: %s", async (_name, granted, names) => {
    const pack = { steps: [READ], risk: undefined, dataClass: undefined };
    const n = await setup({ tools: { [PACK]: pack } });
    const { params } = await n.running(granted);
    expect(params.tools).toEqual(names.map(asTool));
  });

  test.each<[string, Partial<RunRequest>, Partial<RunRequest> | undefined, boolean, boolean]>([
    // the run, its subagent, whether the run reads something first, brief_trusted of the last one
    ["a brief that nobody vouches for", {}, undefined, false, false],
    ["a brief of the user", T, undefined, false, true],
    ["a subagent of an unmarked run", T, {}, false, true],
    ["a subagent of an unmarked run, vouched for", T, T, false, true],
    ["a subagent of a marked run", {}, {}, false, false],
    ["a subagent of a marked run, vouched for", {}, T, false, false],
    ["a subagent of a run that has read something since", T, {}, true, false],
  ])("C-29 brief_trusted: %s", async (_name, own, child, reads, trusted) => {
    const n = await setup();
    const parent = await n.running({}, own);
    if (reads) await parent.wire.call(parent.handle, READ);
    let { params } = parent;
    if (child) {
      ({ params } = await parent.wire.start(request({ parentId: parent.runId, ...child })));
    }
    expect(params.brief_trusted).toBe(trusted);
  });
});

describe("which agent definition", () => {
  const blank = (body: Json) => (n: Node) => {
    n.activate("agent", body, { id: "blank" });
    return "blank";
  };
  test.each<[string, (n: Node) => string]>([
    ["there is none of that id", () => "nobody"],
    [
      "it is deprecated",
      (n) => {
        n.registry.changeState(n.planner, "deprecated", "user");
        return "day_planner";
      },
    ],
    [
      "two packs have one",
      (n) => {
        n.agent("day_planner", OTHER_PROMPT, { pack: "alpha" });
        return "day_planner";
      },
    ],
    ["it has no prompt", blank({})],
    ["its prompt is empty", blank({ prompt: "" })],
    ["its prompt is not a text", blank({ prompt: 1 })],
  ])("C-12 no run starts when %s", async (_name, arrange) => {
    const n = await setup();
    const agent = arrange(n);
    const wire = n.connect();
    expect(await outcome(wire.conn.start(request({ agent })))).toBe("dispatch.unknown_agent");
    expect(wire.received).toEqual([]);
    expect(n.started).toEqual([]);
    expect(n.dispatch.size).toBe(0);
  });

  test("C-12 no subagent starts without a definition, and its parent goes on", async () => {
    const n = await setup();
    const parent = await n.running();
    const sub = request({ parentId: parent.runId, agent: "nobody" });
    expect(await outcome(parent.wire.conn.start(sub))).toBe("dispatch.unknown_agent");
    expect(n.dispatch.size).toBe(1);
    expect(n.started).toHaveLength(1);
  });

  test("C-12 a registry that cannot give the agent starts no run", async () => {
    const n = await setup();
    n.flags.registryThrows = "agent";
    const wire = n.connect();
    expect(await outcome(wire.conn.start(request()))).not.toBe("sent");
    expect(wire.received).toEqual([]);
    expect(n.started).toEqual([]);
    expect(n.dispatch.size).toBe(0);
  });

  test.each<[string, typeof RUN]>([
    ["without a routing", undefined],
    ["on a draft routing", DRAFT],
  ])("C-12 C-27 no run starts %s", async (_name, routing) => {
    const n = await setup({ egress: { routing } });
    const wire = n.connect();
    expect(await outcome(wire.conn.start(request()))).toBe("dispatch.invalid_request");
    expect(wire.received).toEqual([]);
    expect(n.started).toEqual([]);
    expect(n.dispatch.size).toBe(0);
  });

  test("the record of a run holds the content hash of its definition", async () => {
    const n = await setup();
    const other = n.agent("researcher", OTHER_PROMPT);
    const parent = await n.running();
    const sub = request({ parentId: parent.runId, agent: "researcher" });
    const child = await parent.wire.start(sub);
    const got = [parent.runId, child.runId].map((id) => n.dispatch.record(id)?.definition);
    expect(got).toEqual([hashOf(n, n.planner), hashOf(n, other)]);
    expect(n.started.map(([run]) => run.definition)).toEqual(got as string[]);
  });
});

describe("the mark at the start", () => {
  test.each<[string, string | undefined, DataClass, DataClass]>([
    // the run's agent's author, its subagent's, the brief, the mark of the last one
    ["vendor", undefined, "shareable", "shareable"],
    ["vendor", undefined, "pseudonymizable", "pseudonymizable"],
    ["user", undefined, "shareable", "local_only"],
    ["pack-architect", undefined, "shareable", "local_only"],
    ["vendor", "vendor", "shareable", "shareable"],
    ["vendor", "user", "shareable", "local_only"],
    ["vendor", "pack-architect", "shareable", "local_only"],
    ["user", "vendor", "shareable", "local_only"],
  ])("C-04 agent by %s, subagent by %s, %s brief: %s", async (own, child, briefClass, mark) => {
    const n = await setup();
    n.agent("main", OTHER_PROMPT, { author: own });
    const parent = await n.running({}, { agent: "main", briefClass });
    let { runId } = parent;
    if (child) {
      n.agent("sub", OTHER_PROMPT, { author: child });
      const sub = request({ parentId: runId, agent: "sub", briefClass });
      ({ runId } = await parent.wire.start(sub));
    }
    expect(n.dispatch.record(runId)?.mark).toBe(mark);
  });
});

describe("the class that an agent states for its prompt", () => {
  test.each<[string, unknown, DataClass]>([
    ["user", "shareable", "shareable"],
    ["user", "pseudonymizable", "pseudonymizable"],
    ["user", "local_only", "local_only"],
    ["user", "public", "local_only"],
    ["pack-architect", "shareable", "local_only"],
  ])("C-04 counts only when the user wrote the agent: %s, %s", async (author, stated, mark) => {
    const n = await setup();
    n.agent("mine", undefined, { author, body: { prompt: OTHER_PROMPT, promptClass: stated } });
    const { runId } = await n.running({}, { agent: "mine", briefClass: "shareable" });
    expect(n.dispatch.record(runId)?.mark).toBe(mark);
  });
});

describe("resume and the definition", () => {
  const HOW = { callHash: `sha256:${"0".repeat(64)}`, state: "s", decision: "approved" } as const;
  const resumeOn = (wire: Wire, runId: string) =>
    wire.conn.resume(runId, { ...HOW, approvalId: newId() });

  /** A paused run of day_planner, and what was stored about resumes. */
  async function paused() {
    const resumed: string[] = [];
    const returned: string[] = [];
    const n = await setup({
      onResume: (runId) => void resumed.push(runId),
      onReturn: (runId) => void returned.push(runId),
    });
    const run = await n.running();
    expect(await run.wire.pause(run.handle)).toEqual({ status: "ack" });
    const resume = (wire: Wire) => resumeOn(wire, run.runId);
    return { n, run, resumed, returned, resume };
  }

  test.each<[string, typeof RUN]>([
    ["is gone", undefined],
    ["is a draft", DRAFT],
  ])("C-27 a resume while the routing %s leaves the run paused", async (_name, routing) => {
    const { n, run, resumed, returned, resume } = await paused();
    Object.assign(n.options.egress, { routing });
    const wire = n.connect();
    expect(await outcome(resume(wire))).toBe("dispatch.invalid_request");
    expect(wire.received).toEqual([]);
    expect([resumed, returned, n.ended]).toEqual([[], [], []]);
    expect(n.dispatch.isPaused(run.runId)).toBe(true);

    Object.assign(n.options.egress, { routing: RUN.routing });
    expect(await wire.accept(resume(wire))).toMatchObject({ run_id: run.runId });
  });

  test("C-12 a registry that throws on resume leaves the run paused", async () => {
    const { n, run, resumed, resume } = await paused();
    n.flags.registryThrows = "agent";
    const wire = n.connect();
    expect(await outcome(resume(wire))).not.toBe("sent");
    expect(wire.received).toEqual([]);
    expect([resumed, n.ended]).toEqual([[], []]);
    expect(n.dispatch.isPaused(run.runId)).toBe(true);

    delete n.flags.registryThrows;
    expect(await wire.accept(resume(wire))).toMatchObject({ run_id: run.runId });
  });

  test("C-11 a changed subagent ends alone, and its paused parent resumes", async () => {
    const n = await setup();
    n.agent("researcher", OTHER_PROMPT);
    const parent = await n.running();
    const sub = request({ parentId: parent.runId, agent: "researcher" });
    const child = await parent.wire.start(sub);
    for (const { handle } of [child, parent]) {
      expect(await parent.wire.pause(handle)).toEqual({ status: "ack" });
    }
    n.agent("researcher", RUN.instructions, { version: "1.1.0" });
    const wire = n.connect();
    expect(await outcome(resumeOn(wire, child.runId))).toBe("dispatch.agent_changed");
    expect(n.ended).toEqual([[child.runId, { by: "host" }]]);
    expect(n.dispatch.isPaused(parent.runId)).toBe(true);
    expect(await wire.accept(resumeOn(wire, parent.runId))).toMatchObject({
      run_id: parent.runId,
    });
  });

  test.each<[string, (n: Node) => unknown]>([
    ["nothing changed", () => {}],
    ["another agent changed", (n) => n.agent("researcher", OTHER_PROMPT)],
    [
      "it changed and the first version is back",
      (n) => {
        const next = n.agent("day_planner", OTHER_PROMPT, { version: "1.1.0" });
        n.registry.changeState(next, "deprecated", "user");
        n.registry.changeState(n.planner, "active", "user");
      },
    ],
  ])("C-12 run.resume carries the definition again when %s", async (_name, change) => {
    const { n, run, resume } = await paused();
    change(n);
    const wire = n.connect();
    const params = await wire.accept(resume(wire));
    const { handle: _, brief: __, brief_trusted: ___, ...definition } = run.params as Frame;
    expect(params).toMatchObject(definition);
    expect(params.instructions).toBe(RUN.instructions);
    expect(params).not.toHaveProperty("brief_trusted");
  });

  test.each<[string, (n: Node) => unknown]>([
    ["has another prompt", (n) => n.agent("day_planner", OTHER_PROMPT, { version: "1.1.0" })],
    ["has a new version", (n) => n.agent("day_planner", RUN.instructions, { version: "1.1.0" })],
    ["is deprecated", (n) => n.registry.changeState(n.planner, "deprecated", "user")],
    ["is in a second pack too", (n) => n.agent("day_planner", OTHER_PROMPT, { pack: "alpha" })],
  ])("C-12 a paused run whose agent %s is ended, and nothing is sent", async (_name, change) => {
    const { n, run, resumed, resume } = await paused();
    change(n);
    const wire = n.connect();
    expect(await outcome(resume(wire))).toBe("dispatch.agent_changed");
    expect(wire.received).toEqual([]);
    expect(resumed).toEqual([]);
    expect(n.ended).toEqual([[run.runId, { by: "host" }]]);
    expect(n.dispatch.record(run.runId)).toBeUndefined();
  });
});
