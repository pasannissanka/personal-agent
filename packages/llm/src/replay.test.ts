import {
  Agent,
  type Model,
  type ModelRequest,
  type ModelResponse,
  run,
  tool,
  Usage,
} from "@openai/agents-core";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { cassetteFor, GatewayProvider, ReplayProvider, type Target } from "./index";
import { request, routing } from "./routing.fixture";

const target: Target = { job: "main_agent", tier: "small", modelId: "cloud:test-small" };
const at = "2026-01-01T00:00:00.000Z";
const message = (text: string): ModelResponse["output"][number] => ({
  type: "message",
  role: "assistant",
  status: "completed",
  content: [{ type: "output_text", text }],
});
const reply = (...output: ModelResponse["output"]) => ({
  output,
  usage: new Usage({ inputTokens: 7, outputTokens: 3, totalTokens: 10 }),
});
const lookup = {
  type: "function" as const,
  name: "lookup",
  description: "Looks a word up.",
  parameters: {
    type: "object" as const,
    properties: {},
    required: [],
    additionalProperties: false,
  },
  strict: true,
};
const base = () => request({ tools: [lookup] });
const record = (req: ModelRequest = base(), text = "hi") =>
  cassetteFor(target, req, reply(message(text)), at);
const replay = (cassettes: unknown[], config = routing()) =>
  new ReplayProvider({ routing: config, cassettes });
const call = async (provider: ReplayProvider, req = base(), job = "main_agent") =>
  provider.model(job, { run: "run-1" }).getResponse(req);
const missOf = async (promise: Promise<unknown>) => {
  const error = await promise.then(
    () => expect.unreachable("expected a miss"),
    (e: unknown) => e as Error,
  );
  expect(error.message).toContain("llm.cassette_miss");
  return error.message;
};

describe("ReplayProvider", () => {
  it("returns the recorded output and usage, also as a stream", async () => {
    const provider = replay([{ ...record(), note: "extra fields are allowed" }]);
    const response = await call(provider);
    expect(response.output).toEqual([message("hi")]);
    expect(response.usage).toMatchObject({ inputTokens: 7, outputTokens: 3 });

    const events = [];
    for await (const e of provider.model("main_agent", { run: "r" }).getStreamedResponse(base()))
      events.push(e);
    expect(events.at(-1)).toMatchObject({
      type: "response_done",
      response: { output: [message("hi")], usage: { inputTokens: 7, outputTokens: 3 } },
    });
    expect(() => provider.finish()).not.toThrow();
  });

  it("replays a two-turn SDK run with a function tool call", async () => {
    const agent = (model: Model) =>
      new Agent({
        name: "tester",
        instructions: "Use the tool.",
        model,
        tools: [
          tool({
            name: "lookup",
            description: "Looks up.",
            parameters: z.object({}),
            execute: () => "42",
          }),
        ],
      });
    const replies = [
      reply({ type: "function_call", callId: "c1", name: "lookup", arguments: "{}" }),
      reply(message("it is 42")),
    ];
    const cassettes: unknown[] = [];
    const recorder: Model = {
      async getResponse(req) {
        const next = replies[cassettes.length] ?? expect.unreachable("too many turns");
        cassettes.push(JSON.parse(JSON.stringify(cassetteFor(target, req, next, at))));
        return next;
      },
      getStreamedResponse: () => expect.unreachable("not streamed"),
    };
    await run(agent(recorder), "what is it?");
    const provider = replay(cassettes);
    const result = await run(agent(provider.model("main_agent", { run: "r" })), "what is it?");
    expect(result.finalOutput).toBe("it is 42");
    expect(cassettes).toHaveLength(2);
    provider.finish();
  });

  const user = { type: "message" as const, role: "user" as const, content: "hello" };
  it.each<[string, Partial<ModelRequest>]>([
    [
      "object key order",
      { tools: [Object.fromEntries(Object.entries(lookup).reverse()) as typeof lookup] },
    ],
    ["string input as one user message", { input: [user] }],
    [
      "item id, status, providerData",
      {
        input: [{ ...user, id: "m1", status: "completed", providerData: { a: 1 } } as typeof user],
      },
    ],
  ])("keeps the key across %s", (_name, over) => {
    expect(record({ ...base(), ...over }).key).toBe(record().key);
  });

  it.each<[string, Partial<ModelRequest>]>([
    ["instructions", { systemInstructions: "Be long." }],
    ["tool description", { tools: [{ ...lookup, description: "Other." }] }],
    ["tool choice", { modelSettings: { toolChoice: "required" } }],
    [
      "output type",
      { outputType: { type: "json_schema", name: "out", strict: true, schema: lookup.parameters } },
    ],
    ["message text", { input: "goodbye" }],
  ])("changes the key with the %s", (_name, over) => {
    expect(record({ ...base(), ...over }).key).not.toBe(record().key);
  });

  it("changes the key with the model ID", () => {
    const other = cassetteFor(
      { ...target, modelId: "cloud:other" },
      base(),
      reply(message("hi")),
      at,
    );
    expect(other.key).not.toBe(record().key);
  });

  const canary = "CANARY-7f3a";
  const otherModel = routing();
  otherModel.tiers.small.models.text = "cloud:test-small-2";
  it.each<[string, Partial<ModelRequest>, ReturnType<typeof routing>]>([
    ["prompt", { systemInstructions: canary }, routing()],
    ["tools", { tools: [{ ...lookup, description: canary }] }, routing()],
    ["model", {}, otherModel],
    ["messages", { input: canary }, routing()],
  ])("names %s in a miss, without any text", async (part, over, config) => {
    const text = await missOf(call(replay([record()], config), { ...base(), ...over }));
    expect(text).toContain("pnpm eval:record");
    expect(text).toContain(part);
    for (const secret of [canary, "Be brief", "hello"]) expect(text).not.toContain(secret);
  });

  it("makes a miss final", async () => {
    const provider = replay([record()]);
    await missOf(call(provider, request({ input: "unrecorded" })));
    await missOf(call(provider));
    expect(() => provider.finish()).toThrow("llm.cassette_miss");
  });

  const edited = () => {
    const cassette = record();
    return { ...cassette, request: { ...cassette.request, instructions: "edited by hand" } };
  };
  it.each<[string, () => unknown[]]>([
    ["a bad shape", () => [{ key: "abc" }]],
    ["an edited request", () => [edited()]],
    ["one key with two responses", () => [record(), record(base(), "different")]],
  ])("refuses %s with llm.cassette_invalid", (_name, cassettes) => {
    expect(() => replay(cassettes())).toThrow("llm.cassette_invalid");
  });

  it("throws llm.queued when a job has no target", async () => {
    const provider = replay([]);
    await expect(
      (async () =>
        provider.model("pack_architect", { run: "r", offline: true }).getResponse(base()))(),
    ).rejects.toThrow("llm.queued");
  });
});

it("C-03: the gateway needs Bun, because Node's fetch would ignore the socket", () => {
  const options = { socketPath: "/run/hn.sock", routing: routing("active") };
  expect(() => new GatewayProvider(options)).toThrow("llm.no_socket");
});
