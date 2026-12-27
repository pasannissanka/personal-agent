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
  /** Take requests and never answer them. A string: only those in which a user message holds it. */
  silent?: boolean | string;
  /** Refuse every request with status 500 and this text. */
  failure?: string;
  /** The arguments of the `memory` call. A list: one call after the other, each once the one before has its result. */
  memory?: Record<string, unknown> | readonly Record<string, unknown>[];
  /** The tool that these arguments are for, when it is not `memory`. */
  tool?: string;
  /** The main agent hands this brief to a `coordinator` subagent, which then makes the `memory` call. */
  delegate?: string;
  /** Picks each answer itself: a call of any tool, or the final text. The settings above for calls then do nothing. */
  next?: (request: ChatRequest) => { tool: string; args: object } | string;
}

const NOTE = { action: "write", text: "gym is at 15:30 on weekdays" };

/**
 * An OpenAI chat completions endpoint on 127.0.0.1, not streamed. Without a `tool` message it asks for a `memory`
 * write (with `delegate`, the main agent asks for `run_subagent`), with one it answers with text, or asks for the
 * next call of a `memory` list. With `next`, that decides. `stop` also drops the requests that are still open.
 */
export async function serveModel(script: ModelScript = {}) {
  const { answer = "Noted.", silent = false, memory = NOTE, tool = "memory" } = script;
  const { delegate, failure } = script;
  const requests: ChatRequest[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
      res.writeHead(404).end();
      return;
    }
    if (failure !== undefined) {
      res.writeHead(500).end(failure);
      return;
    }
    const request = JSON.parse(Buffer.concat(chunks).toString()) as ChatRequest;
    requests.push(request);
    const asked = JSON.stringify(request.messages.filter((m) => m.role === "user"));
    if (typeof silent === "string" ? asked.includes(silent) : silent) return;
    const results = request.messages.filter((m) => m.role === "tool").length;
    const isMain = delegate !== undefined && !asked.includes(delegate);
    const calls = isMain ? [{ agent: "coordinator", brief: delegate }] : [memory].flat();
    const args = calls[results];
    const listed = args ? { tool: isMain ? "run_subagent" : tool, args } : answer;
    const turn = script.next ? script.next(request) : listed;
    const isDone = typeof turn === "string";
    const message = isDone
      ? { role: "assistant", content: turn }
      : {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: `call_${results + 1}`,
              type: "function",
              function: { name: turn.tool, arguments: JSON.stringify(turn.args) },
            },
          ],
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

/** The routing of the run.start fixture, with the main agent and subagents on the local tier. */
export function localRouting(): ModelRouting {
  const fixture = readFixtureJson<{ params: { routing: ModelRouting } }>(
    "ipc-host-request/v2/valid/run-start.json",
  );
  const { routing } = fixture.params;
  const main = routing.jobs.main_agent;
  if (!main) throw new Error("the fixture routing has no main_agent job");
  const local = { ...main, tier: "local" as const };
  return { ...routing, jobs: { ...routing.jobs, main_agent: local, subagent_default: local } };
}
