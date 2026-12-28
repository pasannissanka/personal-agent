import { silenceSdk } from "@hn/llm";
import { type ModelResponse, Usage } from "@openai/agents-core";
import { assistantMessage, functionCall, ScriptedModel } from "@openai/agents-core/testing";
import { describe, expect, it } from "vitest";
import { fenceUntrusted, runLoop } from "../index";

silenceSdk();

type Options = Parameters<typeof runLoop>[1];
type Run = Parameters<typeof runLoop>[0];
type Result = Awaited<ReturnType<Options["host"]["call"]>>;

const [handle1, handle2, handle3] = [1, 2, 3].map((n) => `rh_test-handle-000000000000${n}`);
const [approval1, approval2] = ["01JD0000000000000000000005", "01JD0000000000000000000006"];
const callHash = `sha256:${"ab".repeat(32)}`;
const fields = {
  run_id: "01JD0000000000000000000001",
  agent: "day_planner",
  instructions: "You plan synthetic days.",
  job: "main_agent",
  tier: "small" as const,
  max_turns: 5,
  tools: ["query", "mcp__notes__create_page"].map((name) => ({
    name,
    description: `Synthetic tool ${name}.`,
    input_schema: { type: "object", properties: {}, required: [], additionalProperties: true },
  })),
  // The loop gets its models ready made, so it reads no routing.
  routing: {} as Extract<Run, { brief: string }>["routing"],
};
const first = {
  ...fields,
  handle: handle1 as string,
  brief: "Synthetic brief.",
  brief_trusted: true,
};
const resume = (state: string, over: object = {}): Run => ({
  ...fields,
  handle: handle2 as string,
  approval_id: approval1 as string,
  call_hash: callHash,
  decision: "approved",
  state,
  ...over,
});

let ids = 0;
const newId = () => `01JD${String(++ids).padStart(22, "0")}`;

const turn = (...output: ModelResponse["output"]): ModelResponse => ({
  output,
  usage: new Usage({ inputTokens: 7, outputTokens: 3, totalTokens: 10 }),
});
const callOf = (callId: string, name = "query") =>
  functionCall(name, JSON.stringify({ q: callId }), { callId });
const create = (callId: string) => callOf(callId, "mcp__notes__create_page");
const final = () => turn(assistantMessage("Synthetic plan drafted."));
const completed = { type: "finished", outcome: "completed", summary: "Synthetic plan drafted." };
const ok = (content: unknown): Result => ({ status: "ok", content, taint: "local_only" });
const interrupted = (approval_id = approval1 as string): Result => ({
  status: "interrupted",
  approval_id,
  call_hash: callHash,
});

/** One agentd life: fresh model and host every time. */
async function life(params: Run, answers: ModelResponse[], ...results: Result[]) {
  const model = new ScriptedModel(answers);
  const sent: Parameters<Options["host"]["call"]>[1][] = [];
  const host: Options["host"] = {
    async call(_method, call) {
      sent.push(call as (typeof sent)[number]);
      const result = results.shift();
      if (!result) throw new Error("synthetic: no result left");
      return result;
    },
    notify() {},
  };
  const end = await runLoop(params, {
    host,
    llm: { model: () => model },
    newId,
    signal: new AbortController().signal,
  });
  const state = end.type === "paused" ? end.state : "";
  return { end, state, sent, model };
}

type Item = { type?: string; output?: { text: string } | string };
const resultTexts = (model: ScriptedModel) =>
  ((model.calls.at(-1)?.request.input ?? []) as Item[])
    .filter((item) => item.type === "function_call_result")
    .map(({ output }) => (typeof output === "string" ? output : output?.text));

const paused = () => life(first, [turn(create("c1"))], interrupted());

/** Changes the one top-level version field of our envelope. */
function otherEnvelope(state: string): string {
  const envelope = JSON.parse(state) as Record<string, unknown>;
  const key = Object.keys(envelope).find((name) => /^(v|version)$/.test(name));
  expect(key, "the envelope has a `v` or `version` field").toBeDefined();
  return JSON.stringify({ ...envelope, [key as string]: 999 });
}

function otherSdkSchema(state: string): string {
  const changed = state.replace(
    /(\$schemaVersion\\*":\\*")[\d.]+/,
    (_all, prefix: string) => `${prefix}0.1`,
  );
  expect(changed, "the state holds the SDK's $schemaVersion").not.toBe(state);
  return changed;
}

describe("runLoop resume", () => {
  it("C-29 an untrusted brief is still fenced after a resume", async () => {
    const params = { ...first, brief_trusted: false };
    const before = await life(params, [turn(create("c1"))], interrupted());
    const after = await life(resume(before.state), [final()], ok("one"));
    expect(after.end).toEqual(completed);
    const input = after.model.calls[0]?.request.input as { role?: string; content?: unknown }[];
    const content = fenceUntrusted("brief", first.brief);
    expect(input[0]).toMatchObject({ role: "user", content });
  });

  it("repeats the approved call once with the approval, then sends the rest", async () => {
    const before = await life(
      first,
      [turn(callOf("c1"), create("c2"), callOf("c3"))],
      ok("one"),
      interrupted(),
    );
    expect(before.sent).toHaveLength(2);
    const after = await life(resume(before.state), [final()], ok("two"), ok("three"));

    expect(after.end).toEqual(completed);
    const approved = before.sent[1];
    expect(after.sent).toEqual([
      { ...approved, handle: handle2, approval_id: approval1 },
      {
        handle: handle2,
        call_id: expect.any(String),
        tool: "query",
        args: { q: "c3" },
      },
    ]);
    const used = before.sent.map((call) => call.call_id);
    expect(used).not.toContain(after.sent[1]?.call_id);
    expect(resultTexts(after.model)).toEqual([
      fenceUntrusted("query", "one"),
      fenceUntrusted("mcp__notes__create_page", "two"),
      fenceUntrusted("query", "three"),
    ]);
    expect(after.model.calls).toHaveLength(1);
  });

  it("answers an unreadable call of the same answer before it pauses, so a resume never sends it", async () => {
    const unreadable = functionCall("query", "not json", { callId: "c2" });
    const before = await life(first, [turn(create("c1"), unreadable)], interrupted());
    const after = await life(resume(before.state), [final()], ok("one"));

    expect(after.end).toEqual(completed);
    expect(after.sent).toHaveLength(1);
    expect(resultTexts(after.model)).toContainEqual(
      expect.stringMatching(/^failed: invalid_args\n/),
    );
  });

  it("C-13 fails when the host asks again for a call that it has approved", async () => {
    const { state } = await paused();
    const { end, sent, model } = await life(resume(state), [final()], interrupted(approval2));
    expect(end).toEqual({
      type: "finished",
      outcome: "failed",
      error_code: "HOST_BROKE_CONTRACT",
    });
    expect(sent).toHaveLength(1);
    expect(model.calls).toEqual([]);
  });

  it("pauses again on a later call, and that state resumes too", async () => {
    const one = await life(first, [turn(create("c1"), create("c2"))], interrupted());
    const two = await life(resume(one.state), [], ok("one"), interrupted(approval2));
    expect(two.end).toEqual({ type: "paused", state: expect.any(String) });
    expect(two.sent).toHaveLength(2);

    const params = resume(two.state, { handle: handle3, approval_id: approval2 });
    const three = await life(params, [final()], ok("two"));
    expect(three.end).toEqual(completed);
    expect(three.sent).toEqual([{ ...two.sent[1], handle: handle3, approval_id: approval2 }]);
    expect(resultTexts(three.model)).toEqual([
      fenceUntrusted("mcp__notes__create_page", "one"),
      fenceUntrusted("mcp__notes__create_page", "two"),
    ]);
  });

  it("does not send a rejected call and sends the rest", async () => {
    const before = await life(first, [turn(create("c1"), callOf("c2"))], interrupted());
    const params = resume(before.state, { decision: "rejected" });
    const after = await life(params, [final()], ok("two"));
    expect(after.end).toEqual(completed);
    expect(after.sent).toEqual([
      { handle: handle2, call_id: expect.any(String), tool: "query", args: { q: "c2" } },
    ]);
    expect(resultTexts(after.model)).toEqual(["denied: rejected", fenceUntrusted("query", "two")]);
  });

  it.each<[string, (state: string) => Run]>([
    ["state that is not JSON", () => resume("not json")],
    ["an empty object", () => resume("{}")],
    ["another envelope version", (state) => resume(otherEnvelope(state))],
    ["another SDK schema version", (state) => resume(otherSdkSchema(state))],
    ["the state of another run", (s) => resume(s, { run_id: "01JD0000000000000000000002" })],
    ["another approval", (s) => resume(s, { approval_id: approval2 })],
  ])("fails with STATE_INVALID on %s, calling nothing", async (_name, params) => {
    const before = await paused();
    expect(before.end.type).toBe("paused");
    const after = await life(params(before.state), [final()], ok("one"));
    expect(after.end).toEqual({ type: "finished", outcome: "failed", error_code: "STATE_INVALID" });
    expect(after.model.calls).toHaveLength(0);
    expect(after.sent).toEqual([]);
  });
});
