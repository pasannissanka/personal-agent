/** Every IPC cassette against the real Dispatch, with FakeAgent as agentd. */
import { describe, expect, test } from "bun:test";
import { FakeAgent, ipcCassettes } from "@hn/testkit";
import type { DispatchError } from "./index";
import { type Json, request, setup, WRITE } from "./setup.bun.test";

const unavailable = async () => ({
  status: "failed",
  code: "unavailable",
  content: { message: "Synthetic service unavailable." },
  dataClass: "local_only",
});
/** Where the recording's call succeeds without an approval, the risk has to allow it. */
const WRITE_TOOL: Record<string, Json> = {
  "tool-call.json": { risk: "draft" },
  "tool-failed.json": { risk: "draft", run: unavailable },
};

/** A gateway that answers as the recording says. A stopped answer gives its pieces and then nothing. */
const gateway = (frames: { frame: Json }[]) => ({
  llm: async () => {
    const result = frames
      .map(({ frame }) => frame.result as { status: string; http_status: number } | undefined)
      .find((r) => r?.status === "answered");
    const status = result?.http_status ?? 503;
    if (status === 403) return new Response(null, { status });
    const body = new ReadableStream({
      start(c) {
        for (const { frame } of frames) {
          if (frame.method !== "model.chunk") continue;
          c.enqueue(Buffer.from((frame.params as { data: string }).data));
        }
        if (status !== 499) c.close();
      },
    });
    return new Response(body);
  },
});

describe("IPC contract", () => {
  test.each(Object.entries(ipcCassettes()))("the host follows %s", async (file, cassette) => {
    const tools = { [WRITE]: WRITE_TOOL[file] ?? {} };
    const n = await setup({ tools, egress: gateway(cassette.frames as { frame: Json }[]) });
    let wire = n.connect();
    const agent = new FakeAgent(cassette, (frame) => wire.send(frame));
    const sent: Promise<unknown>[] = [];
    const refused: string[] = [];
    const track = (p: Promise<unknown>) =>
      sent.push(p.catch((e: DispatchError) => refused.push(e.code)));
    let runId = "";

    for (let due = agent.expected as Json; due; due = agent.expected as Json) {
      const params = due.params as Record<string, string>;
      let started: Promise<string> | undefined;
      if (due.method === "run.start") started = wire.conn.start(request({ briefTrusted: true }));
      if (due.method === "run.cancel") track(wire.conn.cancel(runId, params.reason as "user"));
      if (due.method === "run.expired") n.dispatch.expire(runId);
      if (due.method === "run.resume") {
        const [approval] = n.approvals.pending();
        const decision = params.decision as "approved" | "rejected";
        n.approvals.decide(approval?.id ?? "", decision);
        const { state = "" } = n.paused[0] ?? {};
        wire = n.connect();
        const how = { approvalId: approval?.id ?? "", callHash: approval?.callHash ?? "" };
        track(wire.conn.resume(runId, { ...how, decision, state }));
      }
      agent.receive(await wire.next());
      if (started) runId = await started;
    }

    await Promise.all(sent);
    agent.finish();
    expect(refused).toEqual(file === "unknown-method.json" ? ["dispatch.refused"] : []);
    expect(n.ended.map(([id]) => id)).toEqual([runId]);
  });
});
