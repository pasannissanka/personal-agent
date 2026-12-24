/** `@hn/llm` over agentd's one socket, with the test as the host (ADR-0042). */
import { duplexPair } from "node:stream";
import { GatewayProvider } from "@hn/llm";
import { IpcAgentRequest, type ModelRouting } from "@hn/spec-schema";
import { type Frame, readFixtureJson } from "@hn/testkit";
import type { ModelRequest } from "@openai/agents-core";
import { describe, expect, it } from "vitest";
import { HostConnection } from "./index";

const handle = "rh_test-handle-0000000000001";
const routing = readFixtureJson("model-routing/v0/valid/active.json") as ModelRouting;
const request: ModelRequest = {
  systemInstructions: "Be brief.",
  input: "Say hello to the example persona.",
  modelSettings: {},
  tools: [],
  outputType: "text",
  handoffs: [],
  tracing: false,
};
const usage = { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 };
const message = { role: "assistant", content: "Hello, example persona." };
const completion = JSON.stringify({
  id: "c",
  choices: [{ index: 0, finish_reason: "stop", message }],
  usage,
});
const event = (delta: object, finish_reason: string | null = null) =>
  `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 0, model: "m", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
const stream = [event(message), `${event({}, "stop")}data: [DONE]\n\n`];
const halves = [completion.slice(0, 20), completion.slice(20)];

interface Reply {
  status: number;
  pieces?: string[];
}

/** A provider whose host answers each model.call with the next reply. */
function provider(...replies: Reply[]) {
  const [host, agent] = duplexPair();
  const connection = new HostConnection(agent, { request() {}, event() {} });
  const calls: Frame[] = [];
  const send = (frame: object) => host.write(`${JSON.stringify({ jsonrpc: "2.0", ...frame })}\n`);
  let text = "";
  host.setEncoding("utf8");
  host.on("data", (data: string) => {
    const lines = (text + data).split("\n");
    text = lines.pop() ?? "";
    for (const one of lines) {
      const frame = IpcAgentRequest.parse(JSON.parse(one));
      if (frame.method !== "model.call") continue;
      calls.push(frame.params);
      const { status, pieces = [] } = replies.shift() ?? { status: 500 };
      const { call_id } = frame.params;
      for (const piece of pieces) {
        send({ method: "model.chunk", params: { handle, call_id, data: piece } });
      }
      send({ id: frame.id, result: { status: "answered", http_status: status } });
    }
  });
  const gateway = new GatewayProvider({ fetch: connection.modelFetch, routing });
  return { model: gateway.model("main_agent", { run: handle }), calls };
}
const hello = [{ content: [{ type: "output_text", text: message.content }] }];

describe("GatewayProvider over the host socket", () => {
  it("gets a response", async () => {
    const { model, calls } = provider({ status: 200, pieces: halves });
    const response = await model.getResponse(request);
    expect(response.output).toMatchObject(hello);
    expect(response.usage).toMatchObject({ inputTokens: 1, outputTokens: 1 });
    expect(calls).toMatchObject([{ handle, job: "main_agent", tier: "small" }]);
    expect(JSON.parse(calls[0]?.body as string).messages).toHaveLength(2);
  });

  it("gets a streamed response", async () => {
    const { model } = provider({ status: 200, pieces: stream });
    const events: unknown[] = [];
    for await (const one of model.getStreamedResponse(request)) events.push(one);
    expect(events.at(-1)).toMatchObject({ type: "response_done", response: { output: hello } });
  });

  it("falls back to the next tier on a 503", async () => {
    const { model, calls } = provider({ status: 503 }, { status: 200, pieces: halves });
    expect((await model.getResponse(request)).output).toMatchObject(hello);
    expect(calls.map((c) => c.tier)).toEqual(["small", "large"]);
  });
});
