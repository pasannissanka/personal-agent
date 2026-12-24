import { addTraceProcessor, getGlobalTraceProvider, type ModelRequest } from "@openai/agents-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GatewayProvider, LlmError, type ModelFetch } from "./index";
import { request, routing } from "./routing.fixture";

type Seen = { url: string; headers: Headers; model: string };
const canary = "CANARY-7f3a";
const usage = { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 };
const completion = (message: object = { role: "assistant", content: "hi" }) =>
  Response.json({ id: "c", choices: [{ index: 0, finish_reason: "stop", message }], usage });
const status = (code: number) => Response.json({ error: { message: canary } }, { status: code });
const chunk = (delta: object, finish_reason: string | null = null) =>
  `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 0, model: "m", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
const sse = (body: string | ReadableStream<Uint8Array>) =>
  new Response(body, { headers: { "content-type": "text/event-stream" } });
const goodStream = () =>
  sse(`${chunk({ role: "assistant", content: "hi" })}${chunk({}, "stop")}data: [DONE]\n\n`);

let seen: Seen[] = [];
let answer: (model: string, signal?: AbortSignal | null) => Response | Promise<Response>;
/** Stands for agentd's `modelFetch`. */
const fetchModel: ModelFetch = async (input, init) => {
  const url = input instanceof Request ? input.url : String(input);
  const { model } = JSON.parse(init?.body as string) as { model: string };
  seen.push({ url, headers: new Headers(init?.headers), model });
  return answer(model, init?.signal);
};
const ambient = vi.fn(() => Promise.reject(new Error("the global fetch was called")));
beforeEach(() => {
  seen = [];
  answer = () => completion();
  ambient.mockClear();
  vi.stubGlobal("fetch", ambient);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const model = () =>
  new GatewayProvider({ fetch: fetchModel, routing: routing("active") }).model("main_agent", {
    run: "run-1",
  });
const get = async (over: Partial<ModelRequest> = {}) => model().getResponse(request(over));
const stream = async (events: unknown[] = []) => {
  for await (const event of model().getStreamedResponse(request())) events.push(event);
  return events;
};
const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => {
      throw new Error("expected a failure");
    },
    (e: Error) => e,
  );
const both = ["cloud:test-small", "cloud:test-large"];
const models = () => seen.map((s) => s.model);

describe("GatewayProvider", () => {
  it("C-03: only the given fetch is called, whatever the environment says", async () => {
    const hostile = {
      OPENAI_BASE_URL: "https://vendor.example.com/v1",
      OPENAI_API_KEY: "test-not-a-key",
      OPENAI_ORG_ID: "org-test",
      OPENAI_PROJECT_ID: "proj-test",
      OPENAI_CUSTOM_HEADERS: "x-canary: yes",
      HTTP_PROXY: "http://127.0.0.1:9",
    };
    for (const [name, value] of Object.entries(hostile)) vi.stubEnv(name, value);
    answer = (m) => (m === both[0] ? status(503) : completion());
    const response = await get();
    expect(response.output).toMatchObject([{ content: [{ type: "output_text", text: "hi" }] }]);
    expect(response.usage).toMatchObject({ inputTokens: 1, outputTokens: 1 });
    expect(models()).toEqual(both);
    expect(seen.map((s) => s.headers.get("x-hn-tier"))).toEqual(["small", "large"]);
    for (const { url, headers } of seen) {
      expect(url).toBe("http://hn-host/llm/v1/chat/completions");
      expect(headers.get("x-hn-job")).toBe("main_agent");
      expect(headers.get("x-hn-run")).toBe("run-1");
    }
    expect(ambient).not.toHaveBeenCalled();
  });

  it("does not follow a redirect", async () => {
    answer = () => Response.redirect("https://elsewhere.example.com/x", 307);
    expect(await failure(get())).toBeInstanceOf(LlmError);
    expect(seen).toHaveLength(1);
    expect(ambient).not.toHaveBeenCalled();
  });

  it.each([503, 429, 408])("tries each target once on %i, then queues", async (code) => {
    answer = () => status(code);
    const error = await failure(get());
    expect(error.message).toContain("llm.queued");
    expect(error.message).not.toContain(canary);
    expect(models()).toEqual(both);
  });

  it("queues when the fetch rejects", async () => {
    answer = () => Promise.reject(new Error(canary));
    const error = await failure(get());
    expect(error.message).toContain("llm.queued");
    expect(error.message).not.toContain(canary);
    expect(models()).toEqual(both);
  });

  it.each([400, 403])("refuses on %i without a fallback", async (code) => {
    answer = () => status(code);
    const error = await failure(get());
    expect(error.message).toContain("llm.refused");
    expect(error.message).not.toContain(canary);
    expect(seen).toHaveLength(1);
  });

  const nameless = { id: "c1", type: "function", function: { arguments: "{}" } };
  it.each<[string, () => Response]>([
    ["no choices", () => Response.json({ id: "c", choices: [], usage })],
    [
      "a malformed tool call",
      () => completion({ role: "assistant", content: null, tool_calls: [nameless] }),
    ],
  ])("gives llm.bad_response for %s without a fallback", async (_name, reply) => {
    answer = reply;
    await expect(get()).rejects.toThrow("llm.bad_response");
    expect(seen).toHaveLength(1);
  });

  it("gives llm.aborted without a fallback", async () => {
    const controller = new AbortController();
    answer = (_, signal) =>
      new Promise<Response>((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(signal.reason));
        controller.abort();
      });
    await expect(get({ signal: controller.signal })).rejects.toThrow("llm.aborted");
    expect(seen).toHaveLength(1);
  });

  it("streams, falling back on a 503 before the first event", async () => {
    answer = (m) => (m === both[0] ? status(503) : goodStream());
    expect((await stream()).at(-1)).toMatchObject({ type: "response_done" });
    expect(models()).toEqual(both);
  });

  it("does not fall back when a stream breaks after the first event", async () => {
    let pulls = 0;
    const first = new TextEncoder().encode(chunk({ role: "assistant", content: "h" }));
    // Breaks only once the first part has been asked for and given.
    const broken = new ReadableStream<Uint8Array>(
      { pull: (c) => (pulls++ ? c.error(new Error("broken")) : c.enqueue(first)) },
      { highWaterMark: 0 },
    );
    answer = () => sse(broken);
    const events: unknown[] = [];
    expect(await failure(stream(events))).toBeInstanceOf(LlmError);
    expect(events.length).toBeGreaterThan(0);
    expect(seen).toHaveLength(1);
  });

  it("does not take a stream that ends early for a whole answer", async () => {
    answer = () => sse(chunk({ role: "assistant", content: "h" }));
    const events: unknown[] = [];
    expect(await failure(stream(events))).toMatchObject({ code: "llm.unavailable" });
    expect(events).not.toContainEqual(expect.objectContaining({ type: "response_done" }));
  });

  it("C-27: provider data in the settings cannot replace the routed model", async () => {
    await get({ modelSettings: { providerData: { model: "cloud:other" } } });
    expect(models()).toEqual([both[0] as string]);
  });

  it("refuses a draft routing with llm.draft_routing", () => {
    const options = { fetch: fetchModel, routing: routing("draft") };
    expect(() => new GatewayProvider(options)).toThrow("llm.draft_routing");
  });

  it("C-20: leaves no trace processor after construction", () => {
    addTraceProcessor({
      onTraceStart: async () => {},
      onTraceEnd: async () => {},
      onSpanStart: async () => {},
      onSpanEnd: async () => {},
      shutdown: async () => {},
      forceFlush: async () => {},
    });
    new GatewayProvider({ fetch: fetchModel, routing: routing("active") });
    expect(getGlobalTraceProvider().getProcessors()).toEqual([]);
  });
});
