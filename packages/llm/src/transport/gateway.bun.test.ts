import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { addTraceProcessor, getGlobalTraceProvider, type ModelRequest } from "@openai/agents-core";
import { GatewayProvider, LlmError } from "../index";
import { request, routing } from "../routing.fixture";

type Seen = { path: string; headers: Headers; model: string };
const dir = mkdtempSync(join(tmpdir(), "hn-llm-"));
const socketPath = join(dir, "h.sock");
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
let answer: (model: string) => Response | Promise<Response> = () => completion();
// node:http, not the Bun global, which the runtime zone denies.
const serve = (listener: RequestListener) => createServer(listener);
const host = serve(async (req, res) => {
  const { model } = JSON.parse(Buffer.concat(await req.toArray()).toString()) as { model: string };
  const headers = new Headers(req.headers as Record<string, string>);
  seen.push({ path: req.url ?? "", headers, model });
  const reply = await answer(model);
  res.writeHead(reply.status, Object.fromEntries(reply.headers));
  try {
    for await (const part of reply.body ?? []) res.write(part);
    res.end();
  } catch {
    res.destroy();
  }
}).listen(socketPath);
beforeEach(() => {
  seen = [];
  answer = () => completion();
});
afterAll(() => {
  host.closeAllConnections();
  host.close();
  rmSync(dir, { recursive: true, force: true });
});

const model = (path = socketPath) =>
  new GatewayProvider({ socketPath: path, routing: routing("active") }).model("main_agent", {
    run: "run-1",
  });
const get = async (over: Partial<ModelRequest> = {}, path = socketPath) =>
  model(path).getResponse(request(over));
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
  it("C-03: only the host socket is called, with no key and no ambient headers", async () => {
    const hostile = {
      OPENAI_BASE_URL: "https://vendor.example.com/v1",
      OPENAI_API_KEY: "test-not-a-key",
      OPENAI_ORG_ID: "org-test",
      OPENAI_PROJECT_ID: "proj-test",
      OPENAI_CUSTOM_HEADERS: "x-canary: yes",
      HTTP_PROXY: "http://127.0.0.1:9",
    };
    const before = Object.keys(hostile).map((k) => [k, process.env[k]] as const);
    Object.assign(process.env, hostile);
    try {
      answer = (m) => (m === both[0] ? status(503) : completion());
      const response = await get();
      expect(response.output).toMatchObject([{ content: [{ type: "output_text", text: "hi" }] }]);
      expect(response.usage).toMatchObject({ inputTokens: 1, outputTokens: 1 });
      expect(models()).toEqual(both);
      expect(seen.map((s) => s.headers.get("x-hn-tier"))).toEqual(["small", "large"]);
      for (const { path, headers } of seen) {
        expect(path).toBe("/llm/v1/chat/completions");
        expect(headers.get("x-hn-job")).toBe("main_agent");
        expect(headers.get("x-hn-run")).toBe("run-1");
        const names = [...headers.keys()];
        expect(names.filter((n) => /^(authorization|openai-|x-canary)/.test(n))).toEqual([]);
      }
    } finally {
      for (const [k, v] of before) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  it("does not follow a redirect", async () => {
    let hits = 0;
    const other = serve((_req, res) => {
      hits += 1;
      res.end();
    }).listen(0, "127.0.0.1");
    await new Promise((resolve) => other.once("listening", resolve));
    const { port } = other.address() as AddressInfo;
    try {
      answer = () => Response.redirect(`http://127.0.0.1:${port}/x`, 307);
      expect(await failure(get())).toBeInstanceOf(LlmError);
      expect(hits).toBe(0);
    } finally {
      other.close();
    }
  });

  it.each([503, 429, 408])("tries each target once on %i, then queues", async (code) => {
    answer = () => status(code);
    const error = await failure(get());
    expect(error.message).toContain("llm.queued");
    expect(error.message).not.toContain(canary);
    expect(models()).toEqual(both);
  });

  it("queues when the socket is missing", async () => {
    await expect(get({}, join(dir, "none.sock"))).rejects.toThrow("llm.queued");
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
    answer = () => {
      controller.abort();
      return new Promise<Response>(() => {});
    };
    await expect(get({ signal: controller.signal })).rejects.toThrow("llm.aborted");
    expect(seen).toHaveLength(1);
  });

  it("streams, falling back on a 503 before the first event", async () => {
    answer = (m) => (m === both[0] ? status(503) : goodStream());
    expect((await stream()).at(-1)).toMatchObject({ type: "response_done" });
    expect(models()).toEqual(both);
  });

  it("does not fall back when a stream breaks after the first event", async () => {
    answer = () =>
      sse(
        new ReadableStream({
          async start(controller) {
            controller.enqueue(
              new TextEncoder().encode(chunk({ role: "assistant", content: "h" })),
            );
            await sleep(30);
            controller.error(new Error("broken"));
          },
        }),
      );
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

  it.each(["", "h.sock"])("C-03: refuses the socket path %p, which could mean TCP", (path) => {
    expect(() => model(path)).toThrow("llm.no_socket");
  });

  it("C-27: provider data in the settings cannot replace the routed model", async () => {
    await get({ modelSettings: { providerData: { model: "cloud:other" } } });
    expect(models()).toEqual([both[0] as string]);
  });

  it("refuses a draft routing with llm.draft_routing", () => {
    expect(() => new GatewayProvider({ socketPath, routing: routing("draft") })).toThrow(
      "llm.draft_routing",
    );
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
    new GatewayProvider({ socketPath, routing: routing("active") });
    expect(getGlobalTraceProvider().getProcessors()).toEqual([]);
  });
});
