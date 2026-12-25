/** A scripted stand-in for llama-server, and a routing that sends the main agent to it. */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { ModelRouting } from "@hn/spec-schema";
import { readFixtureJson } from "./fixtures";

export interface ChatRequest {
  messages: { role: string; content?: string | { text?: string }[] | null }[];
  tools?: { function: { name: string } }[];
}

export interface ModelScript {
  /** The final text. */
  answer?: string;
  /** Take requests and never answer them. */
  silent?: boolean;
}

/**
 * An OpenAI chat completions endpoint on 127.0.0.1, not streamed. Without a `tool` message it asks for a `memory`
 * write, with one it answers with text. `stop` also drops the requests that are still open.
 */
export async function serveModel({ answer = "Noted.", silent = false }: ModelScript = {}) {
  const requests: ChatRequest[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
      res.writeHead(404).end();
      return;
    }
    const request = JSON.parse(Buffer.concat(chunks).toString()) as ChatRequest;
    requests.push(request);
    if (silent) return;
    const isDone = request.messages.some((m) => m.role === "tool");
    const args = { action: "write", text: "gym is at 15:30 on weekdays" };
    const call = { name: "memory", arguments: JSON.stringify(args) };
    const message = isDone
      ? { role: "assistant", content: answer }
      : {
          role: "assistant",
          content: null,
          tool_calls: [{ id: "call_1", type: "function", function: call }],
        };
    res.writeHead(200, { "content-type": "application/json" }).end(
      JSON.stringify({
        id: `chatcmpl-${requests.length}`,
        object: "chat.completion",
        created: 0,
        model: "local:example-text",
        choices: [{ index: 0, message, finish_reason: isDone ? "stop" : "tool_calls" }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      }),
    );
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const stop = () =>
    new Promise<void>((done) => {
      server.closeAllConnections();
      server.close(() => done());
    });
  return { port: (server.address() as AddressInfo).port, requests, stop };
}

/** The routing of the run.start fixture, with the main agent on the local tier. */
export function localRouting(): ModelRouting {
  const fixture = readFixtureJson<{ params: { routing: ModelRouting } }>(
    "ipc-host-request/v2/valid/run-start.json",
  );
  const { routing } = fixture.params;
  const main = routing.jobs.main_agent;
  if (!main) throw new Error("the fixture routing has no main_agent job");
  return { ...routing, jobs: { ...routing.jobs, main_agent: { ...main, tier: "local" } } };
}
