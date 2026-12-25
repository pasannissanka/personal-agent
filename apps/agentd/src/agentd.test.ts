import { duplexPair } from "node:stream";
import { readFixtureJson } from "@hn/testkit";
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

  it("serves run.start without a connect argument, as main.ts calls it", async () => {
    const [host, agent] = duplexPair();
    const answer = new Promise<string>((resolve) =>
      host.once("data", (chunk) => resolve(String(chunk))),
    );
    startAgentd(agent);
    const request = readFixtureJson("ipc-host-request/v2/valid/run-start.json");
    host.write(`${JSON.stringify(request)}\n`);
    expect(JSON.parse((await answer).split("\n")[0] ?? "")).toMatchObject({
      id: 1,
      result: { status: "ack" },
    });
    host.destroy();
  });
});
