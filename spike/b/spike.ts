// P0-SPK-b throwaway. Runs unchanged on Bun and on Node (type stripping). Prints one JSON result.
// --phase start:  one turn against the model over a Unix socket; the tool needs approval, so the run
//                 interrupts and the RunState is written to --state.
// --phase resume: a new process loads the RunState, approves, and finishes the turn (tool runs).
// Env: HN_SPIKE_SOCKET, HN_SPIKE_MODEL, HN_SPIKE_STATE, HN_SPIKE_SIDE_EFFECT (file the tool appends to),
//      HN_SPIKE_TRACING=on only for the negative control.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { Readable } from "node:stream";
import {
  Agent,
  getGlobalTraceProvider,
  RunState,
  run,
  setTracingDisabled,
  tool,
} from "@openai/agents";
import { OpenAIChatCompletionsModel } from "@openai/agents-openai";
import OpenAI from "openai";
import { z } from "zod";

const env = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`${k} is not set`);
  return v;
};
const socket = env("HN_SPIKE_SOCKET");
const statePath = env("HN_SPIKE_STATE");
const sideEffect = env("HN_SPIKE_SIDE_EFFECT");
const phase = process.argv[process.argv.indexOf("--phase") + 1];
const isBun = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined";
const runtime = isBun
  ? `bun ${(globalThis as unknown as { Bun: { version: string } }).Bun.version}`
  : `node ${process.version}`;

// C-20: no trace export. Disabled before anything else touches the SDK.
setTracingDisabled(process.env.HN_SPIKE_TRACING !== "on");

// Fetch over the Unix socket. Bun's fetch takes `unix`; Node gets a node:http shim.
const unixFetch: typeof fetch = isBun
  ? (((input: RequestInfo | URL, init?: RequestInit) =>
      fetch(input, { ...init, unix: socket } as RequestInit)) as typeof fetch)
  : ((async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = input instanceof Request ? input : new Request(input, init);
      const url = new URL(req.url);
      const body = req.body ? Buffer.from(await req.arrayBuffer()) : undefined;
      return await new Promise<Response>((resolve, reject) => {
        const r = request(
          {
            socketPath: socket,
            path: url.pathname + url.search,
            method: req.method,
            headers: Object.fromEntries(req.headers),
          },
          (res) => {
            const headers = new Headers();
            for (const [k, v] of Object.entries(res.headers))
              if (v !== undefined) headers.set(k, String(v));
            resolve(
              new Response(Readable.toWeb(res) as ReadableStream, {
                status: res.statusCode,
                headers,
              }),
            );
          },
        );
        r.on("error", reject);
        if (req.signal) req.signal.addEventListener("abort", () => r.destroy(new Error("aborted")));
        r.end(body);
      });
    }) as typeof fetch);

const client = new OpenAI({
  apiKey: "agentd-holds-no-key",
  baseURL: "http://hn-host/v1",
  fetch: unixFetch,
});
const model = new OpenAIChatCompletionsModel(client, process.env.HN_SPIKE_MODEL ?? "local");

const createReminder = tool({
  name: "create_reminder",
  description: "Create a reminder for the user.",
  parameters: z.object({ text: z.string(), when: z.string() }),
  needsApproval: true,
  execute: async ({ text, when }) => {
    appendFileSync(sideEffect, `${JSON.stringify({ text, when, pid: process.pid })}\n`);
    return `Reminder saved: ${text} (${when})`;
  },
});

const agent = new Agent({
  name: "spike-b",
  instructions:
    "You manage reminders. When asked to create one, call create_reminder exactly once, then confirm in one short sentence.",
  model,
  tools: [createReminder],
  modelSettings: { temperature: 0, toolChoice: "auto" },
});

const result: Record<string, unknown> = { runtime, phase, pid: process.pid };
let exit = 0;
try {
  if (phase === "start") {
    const t = performance.now();
    const r = await run(agent, "Create a reminder to water the plants tomorrow at 9am.");
    result.ms = Math.round(performance.now() - t);
    const pending = r.interruptions.map((i) => ({ tool: i.name, arguments: i.arguments }));
    if (pending.length === 0)
      throw new Error(`no approval interrupt; final output: ${String(r.finalOutput)}`);
    if (existsSync(sideEffect)) throw new Error("tool ran before approval");
    writeFileSync(statePath, r.state.toString());
    result.interrupted = pending;
    result.stateBytes = readFileSync(statePath).length;
  } else if (phase === "resume") {
    const t = performance.now();
    const state = await RunState.fromString(agent, readFileSync(statePath, "utf8"));
    const pending = state.getInterruptions();
    for (const i of pending) state.approve(i);
    const r = await run(agent, state);
    result.ms = Math.round(performance.now() - t);
    const effects = existsSync(sideEffect)
      ? readFileSync(sideEffect, "utf8")
          .trim()
          .split("\n")
          .map((l) => JSON.parse(l))
      : [];
    if (effects.length !== 1) throw new Error(`tool ran ${effects.length} times`);
    if (effects[0].pid !== process.pid) throw new Error("tool did not run in the resuming process");
    result.approved = pending.map((i) => i.name);
    result.toolRan = effects[0];
    result.finalOutput = r.finalOutput;
  } else {
    throw new Error("--phase start|resume");
  }
  result.pass = true;
} catch (e) {
  result.pass = false;
  result.error = String(e);
  exit = 1;
}
// Negative control only: give an enabled exporter every chance to send before exit.
if (process.env.HN_SPIKE_TRACING === "on")
  await getGlobalTraceProvider()
    .forceFlush()
    .catch((e) => {
      result.flushError = String(e);
    });
console.log(JSON.stringify(result, null, 2));
process.exit(exit);
