/** agentd's loop over its socket, with the testkit FakeHost as hostd and recorded model answers. */
import { type Duplex, duplexPair } from "node:stream";
import { cassetteFor, ReplayProvider, targetsFor } from "@hn/llm";
import type { IpcCassette, IpcHostRequest, ModelRouting } from "@hn/spec-schema";
import { FakeHost, type Frame, ipcCassettes, readFixtureJson } from "@hn/testkit";
import { type ModelRequest, type ModelResponse, Usage } from "@openai/agents-core";
import { describe, expect, it } from "vitest";
import { startAgentd } from "../agentd";

type Connect = NonNullable<Parameters<typeof startAgentd>[1]>;
type Step = IpcCassette["frames"][number];
type StartParams = Extract<IpcHostRequest, { method: "run.start" }>["params"];

// The agent of the fixture, which every cassette describes too.
const fixture = readFixtureJson<{ params: StartParams }>(
  "ipc-host-request/v2/valid/run-start.json",
).params;
// The start that every cassette has.
const started = { at: "2026-01-01T00:00:00+00:00", time_zone: "Etc/UTC" };
const today = "Today is Thursday, 2026-01-01. This run started at 00:00 (Etc/UTC, UTC+00:00).";
const { routing, harness, instructions, brief, tools } = fixture;
const [handle1, handle2] = [1, 2].map((n) => `rh_test-handle-000000000000${n}`);
const runId = "01JD0000000000000000000001";
const approvalId = "01JD0000000000000000000005";
const callHash = `sha256:${"ab".repeat(32)}`;
const tool = "mcp__notes__create_page";
const args = { title: "Synthetic note" };
const summary = "Synthetic plan drafted.";
// The recorded model side, written by hand: any other context is a cassette miss.
const request = (...after: object[]) =>
  ({
    systemInstructions: `${harness}\n\n${instructions}\n\n${today}`,
    input: [{ type: "message", role: "user", content: brief }, ...after],
    modelSettings: {},
    tools: tools.map(({ name, description, input_schema }) => ({
      type: "function",
      name,
      description,
      parameters: input_schema,
      strict: false,
      deferLoading: false,
    })),
    outputType: "text",
    handoffs: [],
    tracing: false,
  }) as unknown as ModelRequest;
const toolCall = {
  type: "function_call" as const,
  callId: "c1",
  name: tool,
  arguments: JSON.stringify(args),
};
const resultItem = (text: string) => ({
  type: "function_call_result",
  name: tool,
  callId: "c1",
  output: { type: "text", text },
});
const fenced = `<untrusted source="${tool}">\n{"created":true}\n</untrusted>`;
const [target] = targetsFor(routing, "main_agent", { run: "r", parent: "small" });
const record = (
  req: ModelRequest,
  output: ModelResponse["output"][number],
  inputTokens: number,
  outputTokens: number,
) => {
  if (!target) throw new Error("the fixture routing has no target for main_agent");
  const usage = new Usage({ inputTokens, outputTokens });
  return cassetteFor(target, req, { output: [output], usage }, "2026-01-01T00:00:00.000Z");
};
const done = (text: string): ModelResponse["output"][number] => ({
  type: "message",
  role: "assistant",
  status: "completed",
  content: [{ type: "output_text", text }],
});
/** A tool call and the final answer. The token counts are those of the cassettes' run.usage. */
const turns = (result: string, text = summary) => [
  record(request(), toolCall, 120, 40),
  record(request(toolCall, resultItem(result)), done(text), 120, 40),
];

// The host side.
const step = (from: Step["from"], frame: object): Step => ({
  from,
  frame: { jsonrpc: "2.0", ...frame },
});
const { handle: _, brief: __, brief_trusted: ___, ...runFields } = { ...fixture, started };
const startFrame = (id = 1, over: object = {}) =>
  step("host", {
    id,
    method: "run.start",
    params: { handle: handle1, ...runFields, brief, brief_trusted: true, ...over },
  });
const resumeFrame = (decision: string, state: string, handle = handle2) =>
  step("host", {
    id: 2,
    method: "run.resume",
    params: {
      handle,
      ...runFields,
      approval_id: approvalId,
      call_hash: callHash,
      decision,
      state,
    },
  });
const ack = (from: Step["from"], id: number) => step(from, { id, result: { status: "ack" } });
const refused = (id: number) =>
  step("agent", {
    id,
    error: { code: -32603, message: "Internal error", hn_code: "IPC_INTERNAL" },
  });
const usage = (input_tokens: number, output_tokens: number, handle = handle1) =>
  step("agent", { method: "run.usage", params: { handle, input_tokens, output_tokens } });
const call = (id: number, over: object = {}) =>
  step("agent", {
    id,
    method: "tool.call",
    params: { handle: handle1, call_id: "01JD0000000000000000000004", tool, args, ...over },
  });
const result = (id: number, value: object) => step("host", { id, result: value });
const created = { status: "ok", content: { created: true }, taint: "local_only" };
const finish = (id: number, handle = handle1) => [
  step("agent", {
    id,
    method: "run.finish",
    params: { handle, outcome: "completed", summary },
  }),
  ack("host", id),
];
const cassette = (...frames: Step[]): IpcCassette => ({
  version: 1,
  description: "Synthetic agentd loop exchange.",
  source: "authored",
  frames,
});
/** Up to run.pause, which the host has not answered. */
const pausing = [
  startFrame(),
  ack("agent", 1),
  usage(120, 40),
  call(1),
  result(1, { status: "interrupted", approval_id: approvalId, call_hash: callHash }),
  step("agent", {
    id: 2,
    method: "run.pause",
    params: { handle: handle1, state: "synthetic state" },
  }),
];
const recorded = (file: string) => ipcCassettes()[file] as IpcCassette;

/** A replay provider for each routing that agentd gets from the host. */
const replayed = (cassettes: unknown[]) => {
  const routings: ModelRouting[] = [];
  const providers: ReplayProvider[] = [];
  const connect: Connect = () => ({
    llm: (given) => {
      routings.push(given);
      const provider = new ReplayProvider({ routing: given, cassettes });
      providers.push(provider);
      return provider;
    },
  });
  /** Also fails when no model was asked for at all. */
  const finish = () => {
    expect(providers.length).toBeGreaterThan(0);
    for (const provider of providers) provider.finish();
  };
  return { connect, routings, finish };
};

/** Reads what agentd writes, one frame at a time. */
function lines(stream: Duplex, receive: (frame: Frame) => void) {
  let text = "";
  stream.setEncoding("utf8");
  stream.on("data", (data: string) => {
    const parts = (text + data).split("\n");
    text = parts.pop() ?? "";
    for (const part of parts) receive(JSON.parse(part) as Frame);
  });
}

interface Wiring {
  /** run.resume goes to a new agentd. */
  restart?: boolean;
  /** The ack of run.pause and run.resume arrive in one chunk. */
  oneChunk?: boolean;
}

/** Plays the cassette against agentd to its end, and throws the first difference. */
async function play(recording: IpcCassette, connect: Connect, wiring: Wiring = {}) {
  const over = Promise.withResolvers<void>();
  let stream: Duplex;
  let paused = false;
  let held = "";
  const host = new FakeHost(recording, (frame) => {
    const line = `${JSON.stringify(frame)}\n`;
    if (wiring.oneChunk && paused && frame.result !== undefined) {
      paused = false;
      held = line;
      return;
    }
    if (wiring.restart && frame.method === "run.resume") stream = boot();
    stream.write(held + line);
    held = "";
  });
  const boot = () => {
    const [near, far] = duplexPair();
    startAgentd(far, connect);
    lines(near, (frame) => {
      paused = frame.method === "run.pause";
      try {
        host.receive(frame);
      } catch {
        // host.finish() throws it again.
        over.resolve();
      }
      if (!host.expected) over.resolve();
    });
    return near;
  };
  stream = boot();
  host.start();
  await over.promise;
  // Anything that agentd still sends is a difference too.
  for (let i = 0; i < 20; i++) await new Promise(setImmediate);
  host.finish();
}

const hanging: Connect = () => ({
  llm: () => ({
    model: () => ({
      getResponse: () => new Promise<never>(() => {}),
      async *getStreamedResponse() {
        yield await new Promise<never>(() => {});
      },
    }),
  }),
});

describe("agentd loop", () => {
  it("plays tool-call.json: from the brief through a tool call to the final answer", async () => {
    const { connect, routings, finish } = replayed(turns(fenced));
    await play(recorded("tool-call.json"), connect);
    finish();
    expect(routings[0]).toEqual(routing);
  });

  it.each([
    ["approved", fenced, summary],
    ["rejected", "denied: rejected", "The synthetic change was not approved."],
  ] as const)("plays approval-%s.json: a fresh agentd resumes", async (decision, text, answer) => {
    const { connect, finish } = replayed(turns(text, answer));
    await play(recorded(`approval-${decision}.json`), connect, { restart: true });
    finish();
  });

  it("accepts a run.resume in the same chunk as the ack of run.pause", async () => {
    const { connect, finish } = replayed(turns(fenced));
    await play(recorded("approval-approved.json"), connect, { oneChunk: true });
    finish();
  });

  it("sends an answer again that the host has refused, and finishes once", async () => {
    const output_schema = { type: "object" };
    const answer = { summary, changes: [] };
    const errors = { errors: [{ code: "not_a_json_object", path: "" }] };
    const system = `${harness}\n\n${instructions}\n\n${today}\n\n# Your last answer\n\nOnly one JSON object of this schema, with no other text and no code fence:\n\n${JSON.stringify(output_schema)}`;
    const asked = (...after: object[]) => ({ ...request(...after), systemInstructions: system });
    const again = `Your last answer does not match its schema. Send the whole JSON object again.\n\n<untrusted source="errors">\n${JSON.stringify(errors)}\n</untrusted>`;
    const { connect, finish: checked } = replayed([
      record(asked(), done(summary), 120, 40),
      record(
        asked(done(summary), {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: again }],
        }),
        done(JSON.stringify(answer)),
        120,
        40,
      ),
    ]);
    const finishing = (id: number, params: object) =>
      step("agent", {
        id,
        method: "run.finish",
        params: { handle: handle1, outcome: "completed", ...params },
      });
    await play(
      cassette(
        startFrame(1, { output_schema }),
        ack("agent", 1),
        usage(120, 40),
        finishing(1, { summary }),
        result(1, {
          status: "failed",
          code: "invalid_args",
          content: errors,
          taint: "shareable",
        }),
        usage(120, 40),
        finishing(2, { proposal: answer }),
        ack("host", 2),
      ),
      connect,
    );
    checked();
  });

  it("finishes a cancelled run as CANCELLED", async () => {
    await play(recorded("run-cancel.json"), hanging);
  });

  it("C-10 finishes a run whose cancel crossed its pause", async () => {
    const { connect } = replayed(turns(fenced));
    await play(
      cassette(
        ...pausing,
        step("host", { id: 2, method: "run.cancel", params: { handle: handle1, reason: "user" } }),
        ack("agent", 2),
        result(2, { status: "denied", code: "handle_expired" }),
        step("agent", {
          id: 3,
          method: "run.finish",
          params: { handle: handle1, outcome: "failed", error_code: "CANCELLED" },
        }),
        ack("host", 3),
      ),
      connect,
    );
  });

  it("sends nothing more for an expired run", async () => {
    const { connect } = replayed(turns(fenced));
    await play(
      cassette(
        startFrame(),
        ack("agent", 1),
        usage(120, 40),
        call(1),
        step("host", { method: "run.expired", params: { handle: handle1, run_id: runId } }),
        result(1, { status: "denied", code: "handle_expired" }),
      ),
      connect,
    );
  });

  it.each([
    ["run.start", startFrame(2, { handle: handle2 })],
    ["run.resume", resumeFrame("approved", "{}")],
  ])("C-10 a second run.start for a run that agentd has is refused (%s)", async (_name, second) => {
    const { connect, finish: checked } = replayed(turns(fenced));
    await play(
      cassette(
        startFrame(),
        ack("agent", 1),
        usage(120, 40),
        call(1),
        second,
        refused(2),
        result(1, created),
        usage(120, 40),
        ...finish(2),
      ),
      connect,
    );
    checked();
  });

  it("C-27 refuses a run with a draft routing and goes on serving", async () => {
    const [host, agent] = duplexPair();
    const frames: Frame[] = [];
    let seen = Promise.withResolvers<void>();
    startAgentd(agent);
    lines(host, (frame) => {
      frames.push(frame);
      if (frame.error || frame.method === "model.call") seen.resolve();
    });
    const draft = readFixtureJson("model-routing/v0/valid/draft.json");
    host.write(`${JSON.stringify(startFrame(1, { routing: draft }).frame)}\n`);
    await seen.promise;
    expect(frames).toMatchObject([{ id: 1, error: { hn_code: "IPC_INTERNAL" } }]);

    frames.length = 0;
    seen = Promise.withResolvers<void>();
    host.write(`${JSON.stringify(startFrame(2).frame)}\n`);
    await seen.promise;
    expect(frames).toMatchObject([
      { id: 2, result: { status: "ack" } },
      { method: "model.call", params: { handle: handle1, job: "main_agent", tier: "small" } },
    ]);
    host.destroy();
  });

  it("without a connect, acks run.start and sends the model call as model.call (ADR-0042)", async () => {
    const [host, agent] = duplexPair();
    const frames: Frame[] = [];
    const seen = Promise.withResolvers<void>();
    startAgentd(agent);
    lines(host, (frame) => {
      frames.push(frame);
      if (frames.length === 2 || frame.error) seen.resolve();
    });
    host.write(`${JSON.stringify(startFrame().frame)}\n`);
    await seen.promise;
    expect(frames).toMatchObject([
      { id: 1, result: { status: "ack" } },
      { method: "model.call", params: { handle: handle1, job: "main_agent", tier: "small" } },
    ]);
    host.destroy();
  });
});
