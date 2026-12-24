/** agentd's loop over its socket, with the testkit FakeHost as hostd and recorded model answers. */
import { type Duplex, duplexPair } from "node:stream";
import { cassetteFor, GatewayProvider, ReplayProvider, targetsFor } from "@hn/llm";
import type { IpcCassette, ModelRouting } from "@hn/spec-schema";
import { FakeHost, type Frame, ipcCassettes, readFixtureJson } from "@hn/testkit";
import { type ModelRequest, type ModelResponse, Usage } from "@openai/agents-core";
import { describe, expect, it } from "vitest";
import { startAgentd } from "../agentd";

type Connect = NonNullable<Parameters<typeof startAgentd>[1]>;
type Profile = NonNullable<ReturnType<ReturnType<Connect>["profile"]>>;
type Step = IpcCassette["frames"][number];

const routing = readFixtureJson("model-routing/v0/valid/active.json") as ModelRouting;
const [handle1, handle2] = [1, 2].map((n) => `rh_test-handle-000000000000${n}`);
const runId = "01JD0000000000000000000001";
const approvalId = "01JD0000000000000000000005";
const callHash = `sha256:${"ab".repeat(32)}`;
const tool = "mcp__notes__create_page";
const args = { title: "Synthetic note" };
const brief = "Plan a synthetic test day for the example persona.";
const summary = "Synthetic plan drafted.";
const profile: Profile = {
  instructions: "You plan synthetic days.",
  job: "main_agent",
  tools: [
    {
      name: tool,
      description: "Creates a synthetic note.",
      parameters: {
        type: "object",
        properties: { title: { type: "string" } },
        required: ["title"],
        additionalProperties: true,
      },
    },
  ],
  maxTurns: 5,
};

// The recorded model side, written by hand: any other context is a cassette miss.
const request = (...after: object[]) =>
  ({
    systemInstructions: profile.instructions,
    input: [{ type: "message", role: "user", content: brief }, ...after],
    modelSettings: {},
    tools: profile.tools.map((t) => ({
      type: "function",
      ...t,
      strict: false,
      deferLoading: false,
    })),
    outputType: "text",
    handoffs: [],
    tracing: false,
  }) as ModelRequest;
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
const done: ModelResponse["output"][number] = {
  type: "message",
  role: "assistant",
  status: "completed",
  content: [{ type: "output_text", text: summary }],
};
const turns = (result: string) => [
  record(request(), toolCall, 120, 40),
  record(request(toolCall, resultItem(result)), done, 200, 20),
];

// The host side.
const step = (from: Step["from"], frame: object): Step => ({
  from,
  frame: { jsonrpc: "2.0", ...frame },
});
const runFields = { run_id: runId, agent: "day_planner", tier: "small", tools: [tool] };
const startFrame = (id = 1, over: object = {}) =>
  step("host", {
    id,
    method: "run.start",
    params: { handle: handle1, ...runFields, brief, ...over },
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
const approval = (decision: "approved" | "rejected") =>
  cassette(
    ...pausing,
    ack("host", 2),
    resumeFrame(decision, "synthetic state"),
    ack("agent", 2),
    ...(decision === "approved"
      ? [call(3, { handle: handle2, approval_id: approvalId }), result(3, created)]
      : []),
    usage(200, 20, handle2),
    ...finish(4, handle2),
  );

const replayed = (cassettes: unknown[]) => {
  const llm = new ReplayProvider({ routing, cassettes });
  const connect: Connect = () => ({
    llm,
    profile: (agent) => (agent === "day_planner" ? profile : undefined),
  });
  return { llm, connect };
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
  llm: {
    model: () => ({
      getResponse: () => new Promise<never>(() => {}),
      async *getStreamedResponse() {
        yield await new Promise<never>(() => {});
      },
    }),
  },
  profile: () => profile,
});

describe("agentd loop", () => {
  it("runs from the brief through a tool call to the final answer", async () => {
    const { llm, connect } = replayed(turns(fenced));
    await play(
      cassette(
        startFrame(),
        ack("agent", 1),
        usage(120, 40),
        call(1),
        result(1, created),
        usage(200, 20),
        ...finish(2),
      ),
      connect,
    );
    llm.finish();
  });

  it.each([
    ["approved", fenced],
    ["rejected", "denied: rejected"],
  ] as const)("pauses and a fresh agentd resumes it: %s", async (decision, text) => {
    const { llm, connect } = replayed(turns(text));
    await play(approval(decision), connect, { restart: true });
    llm.finish();
  });

  it("accepts a run.resume in the same chunk as the ack of run.pause", async () => {
    const { llm, connect } = replayed(turns(fenced));
    await play(approval("approved"), connect, { oneChunk: true });
    llm.finish();
  });

  it("finishes a cancelled run as CANCELLED", async () => {
    const recording = ipcCassettes()["run-cancel.json"] as IpcCassette;
    await play(recording, hanging);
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
    const { llm, connect } = replayed(turns(fenced));
    await play(
      cassette(
        startFrame(),
        ack("agent", 1),
        usage(120, 40),
        call(1),
        second,
        refused(2),
        result(1, created),
        usage(200, 20),
        ...finish(2),
      ),
      connect,
    );
    llm.finish();
  });

  it("refuses a run for an unknown agent", async () => {
    const { connect } = replayed([]);
    await play(cassette(startFrame(1, { agent: "unknown_agent" }), refused(1)), connect);
  });

  it("acks run.start first, then sends the model call as model.call (ADR-0042)", async () => {
    const [host, agent] = duplexPair();
    const frames: Frame[] = [];
    const seen = Promise.withResolvers<void>();
    startAgentd(agent, (modelFetch) => ({
      llm: new GatewayProvider({ fetch: modelFetch, routing }),
      profile: () => profile,
    }));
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
