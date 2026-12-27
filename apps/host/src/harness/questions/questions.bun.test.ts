import { describe, expect, test } from "bun:test";
import type { DataClass, LogEvent } from "@hn/spec-schema";
import { nodeTools } from "../../mcp/server/index";
import { type HostTool, MAX_OPEN_APPROVALS, type RunRequest } from "../dispatch/index";
import {
  type Json,
  newId,
  READ,
  RUN,
  request,
  type SetupOptions,
  setup,
  stamp,
  type Wire,
  WRITE,
} from "../dispatch/setup.bun.test";
import type { RunScope } from "../permissions/index";
import { runProjector, Sessions } from "../sessions/index";
import type { Answer } from "./index";

const ASK = "ask_user";
const ARGS = { question: "Which synthetic day suits?", choices: ["Monday", "Friday"] };
const typed = (text: string): Answer => ({ kind: "text", text, typed: true });
const untyped = (text: string): Answer => ({ kind: "text", text, typed: false });
const choice = (index: number): Answer => ({ kind: "choice", index });
const denied = (code: string) => ({ status: "denied", code });

/** A hostd with the real `ask_user` over real Sessions. `store` is that of an earlier one. */
async function node(
  options: SetupOptions = {},
  store?: Awaited<ReturnType<typeof setup>>["store"],
) {
  let sessions!: Sessions;
  const n = await setup(options, {
    ...(store && { store }),
    projectors: [runProjector],
    dispatch: (all, on) => {
      const table = nodeTools({
        memory: all.memory as never,
        store: on.store,
        agent: () => undefined,
      });
      const tools = new Map([...all.tools, [ASK, table.get(ASK) as HostTool]]);
      sessions = new Sessions({ ...on, stamp, dispatch: { ...all, tools } });
      return sessions.dispatch;
    },
  });
  /** A run that may ask, and has no mark. */
  const main = (granted: Partial<RunScope> = {}, over: Partial<RunRequest> = {}) =>
    n.running({ tools: [ASK, READ, WRITE], ...granted }, { briefTrusted: true, ...over });
  const events = (): LogEvent[] =>
    n.store.all("SELECT body FROM event ORDER BY seq").map((r) => JSON.parse(String(r.body)));
  return { ...n, sessions, main, events };
}
type Node = Awaited<ReturnType<typeof node>>;
type Run = { wire: Wire; runId: string; handle: string };

/** Asks, and gives the id of the question. */
async function ask({ wire, handle }: Run, args: Json = ARGS): Promise<string> {
  const result = await wire.call(handle, ASK, args);
  expect(result.status).toBe("interrupted");
  return result.approval_id;
}
const hear = ({ wire, handle }: Run, id: string, args: Json = ARGS) =>
  wire.call(handle, ASK, args, id);
const marksIn = (n: Node, { runId }: Run) => {
  const { mark, untrusted } = n.dispatch.record(runId) ?? {};
  return { mark, untrusted };
};

describe("the answer", () => {
  test.each<[string, Answer, Json, DataClass, boolean]>([
    ["typed text", typed("Sunday"), { answer: "Sunday" }, "pseudonymizable", false],
    ["other text", untyped("Sunday"), { answer: "Sunday" }, "local_only", true],
    ["a choice", choice(1), { choice: "Friday" }, "shareable", false],
  ])(
    "C-04 C-19 %s gives the run its class and trust",
    async (_n, answer, content, mark, untrusted) => {
      const local = { ...RUN.routing.jobs.main_agent, tier: "local", maxDataClass: "local_only" };
      const routing = { ...RUN.routing, jobs: { ...RUN.routing.jobs, main_agent: local } };
      const n = await node({ egress: { routing } });
      const run = await n.main({}, { tier: "local" });
      const id = await ask(run);
      expect(marksIn(n, run)).toEqual({ mark: "shareable", untrusted: false });
      n.questions.answer(id, answer);
      expect(await hear(run, id)).toEqual({ status: "ok", content, taint: mark });
      expect(marksIn(n, run)).toEqual({ mark, untrusted });
    },
  );

  test("C-04 C-19 a choice does not take a mark away either", async () => {
    const n = await node();
    const run = await n.main({}, { briefClass: "pseudonymizable" });
    await run.wire.call(run.handle, READ);
    const before = marksIn(n, run);
    expect(before).toEqual({ mark: "pseudonymizable", untrusted: true });
    const id = await ask(run);
    n.questions.answer(id, choice(0));
    await hear(run, id);
    expect(marksIn(n, run)).toEqual(before);
  });

  test("C-04 an answer above what the model may see stays out of the run", async () => {
    const n = await node();
    const run = await n.main({ dataClearance: "pseudonymizable" });
    const id = await ask(run);
    n.questions.answer(id, untyped("zzcanary"));
    const content = { error: "above_clearance" };
    const failed = { status: "failed", code: "unavailable", content, taint: "shareable" };
    expect(await hear(run, id)).toEqual(failed);
    expect(Buffer.concat(run.wire.received).toString()).not.toContain("zzcanary");
  });

  test("C-04 a run that may not see what the user types cannot ask", async () => {
    const n = await node();
    const run = await n.main({ dataClearance: "shareable" });
    expect(await run.wire.call(run.handle, ASK, ARGS)).toEqual(denied("scope_denied"));
    expect(n.questions.pending()).toEqual([]);
  });

  test("C-10 only the call that asked gets it, and once", async () => {
    const n = await node();
    const [run, other] = [await n.main(), await n.main()];
    const id = await ask(run);
    expect(await hear(run, id)).toEqual(denied("approval_invalid"));
    n.questions.answer(id, typed("Sunday"));
    const invalid = denied("approval_invalid");
    expect(await hear(other, id)).toEqual(invalid);
    expect(await hear(run, id, { question: "Another one?" })).toEqual(invalid);
    expect(await hear(run, newId())).toEqual(invalid);
    expect(await hear(run, id)).toMatchObject({ status: "ok" });
    expect(await hear(run, id)).toEqual(invalid);
  });

  test("one question has one answer, and a choice must be one of its choices", async () => {
    const n = await node();
    const run = await n.main();
    const id = await ask(run);
    const open = await ask(run, { question: "At what time?" });
    const code = (code: string) => expect.objectContaining({ code });
    expect(() => n.questions.answer(id, choice(2))).toThrow(code("question.no_such_choice"));
    expect(() => n.questions.answer(open, choice(0))).toThrow(code("question.no_such_choice"));
    n.questions.answer(id, choice(0));
    for (const it of [id, newId(), "not an id"]) {
      expect(() => n.questions.answer(it, typed("x"))).toThrow(code("question.not_pending"));
    }
    expect(n.questions.pending().map((q) => q.id)).toEqual([open]);
  });
});

describe("C-13 an answer is no approval", () => {
  test("the id of a question approves no call, and an approval answers no question", async () => {
    const n = await node();
    const run = await n.main();
    const question = await ask(run);
    const { approval_id } = await run.wire.call(run.handle, WRITE);
    expect(n.approvals.pending().map((a) => a.id)).toEqual([approval_id]);
    expect(() => n.approvals.decide(question, "approved")).toThrow("approval.not_pending");
    expect(() => n.questions.answer(approval_id, typed("yes"))).toThrow("question.not_pending");
    n.questions.answer(question, typed("yes, do it all"));
    n.approvals.decide(approval_id, "approved");
    const invalid = denied("approval_invalid");
    expect(await run.wire.call(run.handle, WRITE, undefined, question)).toEqual(invalid);
    expect(await hear(run, approval_id)).toEqual(invalid);
    expect(n.ran).toEqual([]);
    // Neither attempt has used anything up.
    expect(await hear(run, question)).toMatchObject({ status: "ok" });
    expect(await run.wire.call(run.handle, WRITE, undefined, approval_id)).toMatchObject({
      status: "ok",
    });
  });

  test("C-12 a deny rule refuses the question; an ask rule asks nothing more", async () => {
    const n = await node();
    const rule = (effect: string) =>
      n.activate("permission", { rules: [{ effect, tools: [ASK] }] }, {});
    rule("ask");
    const run = await n.main();
    const id = await ask(run);
    expect(n.approvals.pending()).toEqual([]);
    n.questions.answer(id, choice(0));
    rule("deny");
    expect(await hear(run, id)).toEqual(denied("rule_denied"));
    expect(await run.wire.call(run.handle, ASK, ARGS)).toEqual(denied("rule_denied"));
  });

  test.each(["draft", "irreversible", "money", () => "irreversible"])(
    "a tool that asks and has the risk %p never runs",
    async (risk) => {
      const n = await node({ tools: { [WRITE]: { risk, asks: true } } });
      const run = await n.main();
      expect(await run.wire.call(run.handle, WRITE)).toEqual(denied("rule_denied"));
      expect(n.questions.pending()).toEqual([]);
    },
  );

  test("a tool that asks and has a check never runs", async () => {
    const check = () => ({ basis: "synthetic", dataClass: "none" });
    const n = await node({ tools: { [WRITE]: { risk: "read", asks: true, check } } });
    const run = await n.main();
    expect(await run.wire.call(run.handle, WRITE)).toEqual(denied("rule_denied"));
    expect(n.approvals.pending()).toEqual([]);
  });

  test("a pack tool cannot have a question among its steps", async () => {
    const pack = "pack__planner__digest";
    const n = await node({ tools: { [pack]: { steps: [READ, ASK] } } });
    const run = await n.main({ tools: [pack, READ, ASK] });
    expect(await run.wire.call(run.handle, pack)).toEqual(denied("rule_denied"));
  });
});

test("arguments that are no question are refused, and nobody is asked", async () => {
  const n = await node();
  const run = await n.main();
  const bad = { status: "failed", code: "invalid_args", taint: "shareable" };
  for (const args of [
    {},
    { question: "" },
    { ...ARGS, choices: ["one"] },
    { ...ARGS, typed: true },
  ]) {
    expect(await run.wire.call(run.handle, ASK, args)).toEqual(bad);
  }
  expect(n.questions.pending()).toEqual([]);
});

test("C-11 the open questions and approvals of a run share one limit", async () => {
  const n = await node();
  const run = await n.main();
  for (let i = 0; i < MAX_OPEN_APPROVALS; i++) {
    const [tool, args] = i % 2 ? [ASK, ARGS] : [WRITE, undefined];
    expect((await run.wire.call(run.handle, tool, args)).status).toBe("interrupted");
  }
  const full = denied("budget_exceeded");
  expect(await run.wire.call(run.handle, ASK, ARGS)).toEqual(full);
  expect(await run.wire.call(run.handle, WRITE)).toEqual(full);
  await ask(await n.main());
  n.questions.answer(n.questions.pending()[0]?.id ?? "", choice(0));
  // A subagent takes the last place.
  const parentId = run.runId;
  const child = await run.wire.start(request({ parentId }, { tools: [ASK] }));
  await ask({ wire: run.wire, ...child });
  expect(await run.wire.call(run.handle, ASK, ARGS)).toEqual(full);
});

describe("restart", () => {
  test("the question and its run come back, and the answer goes to a new agentd", async () => {
    const n = await node();
    const run = await n.main();
    const id = await ask(run);
    await run.wire.pause(run.handle, "synthetic opaque state");
    const next = await node({}, n.store);
    expect(next.sessions.recover()).toEqual({ restored: [run.runId], lost: [] });
    expect(next.sessions.waiting()).toEqual([]);
    next.questions.answer(id, typed("Sunday"));
    // Also when hostd stops between the answer and its delivery.
    const last = await node({}, n.store);
    expect(last.sessions.recover().restored).toEqual([run.runId]);
    expect(last.sessions.waiting()).toEqual([run.runId]);
    const wire = last.connect();
    const sent = await wire.accept(last.sessions.resume(wire.conn, run.runId));
    expect(sent).toMatchObject({ approval_id: id, state: "synthetic opaque state" });
    const again = { wire, runId: run.runId, handle: sent.handle as string };
    expect(await hear(again, id)).toMatchObject({ status: "ok", content: { answer: "Sunday" } });
    expect(last.sessions.waiting()).toEqual([]);
  });

  test("the end of a run closes its questions, also when a restart ends it", async () => {
    const n = await node();
    const [ended, lost] = [await n.main(), await n.main()];
    const first = [await ask(ended), await ask(ended)];
    const second = await ask(lost);
    n.questions.answer(first[1] as string, choice(0));
    await ended.wire.finish(ended.handle);
    expect(first.map((id) => n.questions.get(id)?.state)).toEqual(["closed", "closed"]);
    const next = await node({}, n.store);
    expect(next.sessions.recover().lost).toEqual([lost.runId]);
    expect(next.questions.get(second)?.state).toBe("closed");
    expect(() => next.questions.answer(second, choice(0))).toThrow("question.not_pending");
  });

  test("C-17 replay gives the same questions, and the run that they paused", async () => {
    const n = await node();
    const run = await n.main();
    n.questions.answer(await ask(run), untyped("Sunday"));
    await ask(run);
    // The run is paused by nothing but a question.
    await run.wire.pause(run.handle);
    const rows = n.store.all("SELECT * FROM question ORDER BY id");
    const hash = n.log.stateHash();
    n.store.run("DELETE FROM question");
    expect(n.log.replay()).toBe(hash);
    expect(n.store.all("SELECT * FROM question ORDER BY id")).toEqual(rows);
  });
});

test("C-19 the log refuses an event that says more than its source may", async () => {
  const n = await node();
  const run = await n.main();
  const id = await ask(run);
  const [asked] = n.events().filter((e) => e.kind === "question.asked");
  expect(asked).toMatchObject({ trust: "untrusted", data_class: "local_only" });
  const event = (over: Partial<LogEvent>): LogEvent => ({
    ...(asked as LogEvent),
    ...stamp(),
    kind: "question.answered",
    entity_ref: { type: "question", id },
    payload: { answer: untyped("Sunday") },
    trust: "untrusted",
    ...over,
  });
  for (const over of [
    { trust: "user" },
    { payload: { answer: typed("Sunday") } },
    { payload: { answer: choice(0) } },
    { payload: { answer: choice(0.5) }, trust: "user" },
    { payload: { answer: choice(-1) }, trust: "user" },
    { payload: { answer: { kind: "choice", index: 0, typed: true } }, trust: "user" },
    { payload: { answer: "Sunday" } },
    { payload: { answer: untyped("Sunday"), more: 1 } },
    { data_class: "shareable" },
    { entity_ref: { type: "approval", id } },
    { kind: "question.used", payload: { run_id: run.runId, call_hash: "x" }, trust: "system" },
    { kind: "question.asked", payload: asked?.payload },
  ] as Partial<LogEvent>[]) {
    expect(() => n.log.append([event(over)])).toThrow();
  }
  expect(n.questions.get(id)?.state).toBe("pending");
  n.log.append([event({})]);
  expect(n.questions.get(id)?.state).toBe("answered");
});

test("C-11 a question of a subagent waits like one of the main agent", async () => {
  const n = await node();
  const parent = await n.main();
  const scope = { tools: [ASK] };
  const child = await parent.wire.start(request({ parentId: parent.runId }, scope));
  const run = { wire: parent.wire, ...child };
  const id = await ask(run);
  await run.wire.pause(run.handle);
  n.questions.answer(id, choice(1));
  expect(n.sessions.waiting()).toEqual([run.runId]);
  const sent = await run.wire.accept(n.sessions.resume(run.wire.conn, run.runId));
  const again = { ...run, handle: sent.handle as string };
  expect(await hear(again, id)).toMatchObject({ content: { choice: "Friday" } });
});
