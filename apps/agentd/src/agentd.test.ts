import { duplexPair } from "node:stream";
import {
  addTraceProcessor,
  getGlobalTraceProvider,
  setTracingDisabled,
  withCustomSpan,
  withTrace,
} from "@openai/agents-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startAgentd } from "./agentd";

afterEach(() => vi.unstubAllGlobals());

describe("startAgentd", () => {
  it("C-20 agentd starts with tracing export disabled", async () => {
    const fetch = vi.fn(() => Promise.reject(new Error("no network")));
    vi.stubGlobal("fetch", fetch);
    const recorded: unknown[] = [];
    const record = async (item: unknown) => void recorded.push(item);
    const recorder = {
      onTraceStart: record,
      onTraceEnd: record,
      onSpanStart: record,
      onSpanEnd: record,
      shutdown: async () => {},
      forceFlush: async () => {},
    };
    const run = () =>
      withTrace("synthetic", () => withCustomSpan(async () => {}, { data: { name: "synthetic" } }));
    // The SDK turns tracing off by itself under NODE_ENV=test. Turn it on, and see that the recorder works.
    setTracingDisabled(false);
    addTraceProcessor(recorder);
    await run();
    expect(recorded.length).toBeGreaterThan(0);
    recorded.length = 0;

    startAgentd(duplexPair()[0]);
    expect(getGlobalTraceProvider().getProcessors()).toEqual([]);
    addTraceProcessor(recorder);
    await run();
    expect(recorded).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("answers run.start with IPC_UNKNOWN_METHOD while there is no loop", async () => {
    const [host, agent] = duplexPair();
    const answer = new Promise<string>((resolve) =>
      host.once("data", (chunk) => resolve(String(chunk))),
    );
    startAgentd(agent);
    const params = {
      handle: "rh_test-handle-0000000000001",
      run_id: "01JD0000000000000000000001",
      agent: "day_planner",
      tier: "small",
      tools: [],
      brief: "Synthetic brief.",
    };
    host.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "run.start", params })}\n`);
    expect(JSON.parse(await answer)).toMatchObject({
      id: 1,
      error: { code: -32601, hn_code: "IPC_UNKNOWN_METHOD" },
    });
  });
});
