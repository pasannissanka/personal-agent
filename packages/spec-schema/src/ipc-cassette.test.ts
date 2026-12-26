import { listFixtures, readFixtureJson } from "@hn/testkit";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  AGENT_TO_HOST_METHODS,
  DATA_CLASS_KEY,
  HOST_TO_AGENT_METHODS,
  IpcCassette,
  IpcHostRequest,
  IpcResponse,
  REFINEMENTS,
} from "./index";

// WS01-P1-01: contract cassettes (C-09, C-13).

interface Frame {
  from: "host" | "agent";
  frame: {
    id?: number | null;
    method?: string;
    params?: Record<string, unknown>;
    result?: Record<string, unknown>;
  };
}
interface Cassette {
  version: number;
  description: string;
  source: string;
  frames: Frame[];
}

const DIR = "ipc-cassette/v1/valid";
const load = (file: string): Cassette => readFixtureJson<Cassette>(`${DIR}/${file}`);
const all = (): Cassette[] => listFixtures(DIR).map(load);

const issuePaths = (frames: unknown[]): unknown[] =>
  (
    IpcCassette.safeParse({ version: 1, description: "Synthetic.", source: "authored", frames })
      .error?.issues ?? []
  ).map((i) => i.path);

const HANDLE = "rh_test-handle-0000000000001";
const cancel = (id: number) => ({
  from: "host",
  frame: {
    jsonrpc: "2.0",
    id,
    method: "run.cancel",
    params: { handle: HANDLE, reason: "user" },
  },
});
const ack = (from: string, id: number) => ({
  from,
  frame: { jsonrpc: "2.0", id, result: { status: "ack" } },
});
const error = (from: string, id: number | null) => ({
  from,
  frame: { jsonrpc: "2.0", id, error: { code: -32700, message: "Parse error" } },
});
const finish = (id: number) => ({
  from: "agent",
  frame: {
    jsonrpc: "2.0",
    id,
    method: "run.finish",
    params: { handle: HANDLE, outcome: "completed" },
  },
});

const CALL = "01JD0000000000000000000005";
const modelCall = (id: number, callId: string = CALL) => ({
  from: "agent",
  frame: {
    jsonrpc: "2.0",
    id,
    method: "model.call",
    params: { handle: HANDLE, call_id: callId, job: "main_agent", tier: "small", body: "{}" },
  },
});
const chunk = (callId: string = CALL) => ({
  from: "host",
  frame: {
    jsonrpc: "2.0",
    method: "model.chunk",
    params: { handle: HANDLE, call_id: callId, data: "data: [DONE]\n\n" },
  },
});
const stop = {
  from: "agent",
  frame: { jsonrpc: "2.0", method: "model.cancel", params: { handle: HANDLE, call_id: CALL } },
};
const reply = (from: string, id: number, result: object) => ({
  from,
  frame: { jsonrpc: "2.0", id, result },
});
const answered = (id: number, status = 200) =>
  reply("host", id, { status: "answered", http_status: status });

describe("ipc-cassette model calls (ADR-0042)", () => {
  it("accepts pieces, a stop and the answer of an open call", () => {
    expect(issuePaths([modelCall(1), chunk(), stop, chunk(), answered(1, 499)])).toEqual([]);
  });

  it("a model.cancel may cross the answer", () => {
    expect(issuePaths([modelCall(1), answered(1), stop])).toEqual([]);
  });

  it("a model.chunk needs the call_id of an open model.call", () => {
    expect(issuePaths([chunk()])).toEqual([["frames", 0]]);
    expect(issuePaths([modelCall(1), answered(1), chunk()])).toEqual([["frames", 2]]);
    const other = "01JD0000000000000000000006";
    expect(issuePaths([modelCall(1), chunk(other), answered(1)])).toEqual([["frames", 1]]);
  });

  it("two open model calls do not share a call_id; an answered one is free again", () => {
    expect(issuePaths([modelCall(1), modelCall(2), answered(1), answered(2)])).toEqual([
      ["frames", 1],
    ]);
    expect(issuePaths([modelCall(1), answered(1), modelCall(2), answered(2)])).toEqual([]);
  });

  it("a model call ends with answered, or a denial from the host", () => {
    const denied = { status: "denied", code: "handle_expired" };
    expect(issuePaths([modelCall(1), reply("host", 1, denied)])).toEqual([]);
    for (const result of [{ status: "ack" }, { status: "ok", content: "x", taint: "shareable" }]) {
      expect(issuePaths([modelCall(1), reply("host", 1, result)])).toEqual([["frames", 1]]);
    }
  });

  it("answered ends nothing but a model call", () => {
    const result = { status: "answered", http_status: 200 };
    expect(issuePaths([finish(1), answered(1)])).toEqual([["frames", 1]]);
    expect(issuePaths([cancel(1), reply("agent", 1, result)])).toEqual([["frames", 1]]);
  });

  it("model-stream.json splits an SSE line between two pieces that join to a whole stream", () => {
    const { frames } = load("model-stream.json");
    const request = frames.find((f) => f.frame.method === "model.call")?.frame.params;
    expect(JSON.parse(String(request?.body))).toMatchObject({
      model: "routed-by-host",
      stream: true,
    });
    const pieces = frames
      .filter((f) => f.frame.method === "model.chunk")
      .map((f) => String(f.frame.params?.data));
    expect(pieces.length).toBeGreaterThan(1);
    expect(pieces.some((p) => !p.endsWith("\n"))).toBe(true);
    const lines = pieces
      .join("")
      .split("\n")
      .filter((l) => l !== "");
    expect(lines.at(-1)).toBe("data: [DONE]");
    const events = lines.slice(0, -1).map((l) => JSON.parse(l.slice("data: ".length)));
    expect(events.map((e) => e.choices[0].delta.content ?? "").join("")).toBe(
      "Hello, example persona.",
    );
    expect(events.at(-1).choices[0].finish_reason).toBe("stop");
  });
});

describe("ipc-cassette", () => {
  it("every IPC method occurs in a valid cassette", () => {
    const seen = new Set(all().flatMap((c) => c.frames.map((f) => f.frame.method)));
    const methods = [...HOST_TO_AGENT_METHODS, ...AGENT_TO_HOST_METHODS];
    expect(methods.filter((m) => !seen.has(m))).toEqual([]);
  });

  it("every valid cassette is authored (there is no recorder yet)", () => {
    expect(all().map((c) => c.source)).toEqual(all().map(() => "authored"));
  });

  it("every valid cassette starts and resumes the run of the run.start fixture", () => {
    const fields = [
      "agent",
      "harness",
      "instructions",
      "job",
      "tier",
      "max_turns",
      "tools",
      "routing",
    ];
    const pick = (p: Record<string, unknown> = {}) => fields.map((f) => p[f]);
    const fixture = readFixtureJson<Frame["frame"]>("ipc-host-request/v2/valid/run-start.json");
    const runs = all()
      .flatMap((c) => c.frames)
      .filter((f) => f.frame.method === "run.start" || f.frame.method === "run.resume")
      .map((f) => f.frame);
    expect(runs.length).toBeGreaterThan(0);
    for (const { method, params } of runs) {
      expect(pick(params)).toEqual(pick(fixture.params));
      if (method === "run.start") expect(params?.brief_trusted).toBe(true);
    }
  });

  it.each(["approval-approved.json", "approval-rejected.json"])(
    "C-13 %s keeps approval_id and call_hash from interrupted to run.resume",
    (file) => {
      const { frames } = load(file);
      const start = frames.find((f) => f.frame.method === "run.start")?.frame.params;
      const pause = frames.find((f) => f.frame.method === "run.pause")?.frame.params;
      const resume = frames.find((f) => f.frame.method === "run.resume")?.frame.params;
      const stopped = frames.find((f) => f.frame.result?.status === "interrupted")?.frame.result;
      expect(stopped?.approval_id).toEqual(expect.any(String));
      expect(resume?.approval_id).toBe(stopped?.approval_id);
      expect(resume?.call_hash).toBe(stopped?.call_hash);
      expect(resume?.state).toBe(pause?.state);
      expect(resume?.run_id).toBe(start?.run_id);
      expect(resume?.handle).not.toBe(start?.handle);

      const calls = frames.filter((f) => f.frame.method === "tool.call").map((f) => f.frame.params);
      if (resume?.decision === "rejected") {
        expect(calls).toHaveLength(1);
        return;
      }
      const [first, retry] = calls;
      expect(retry).toEqual({
        ...first,
        handle: resume?.handle,
        approval_id: stopped?.approval_id,
      });
    },
  );

  it("names the refinement in x-hn-refine", () => {
    expect(Object.keys(REFINEMENTS)).toContain("c09-cassette-frames");
    expect(IpcCassette.meta()?.["x-hn-refine"]).toEqual(["c09-cassette-frames"]);
  });

  it("accepts a request answered once, and an error with id null", () => {
    expect(issuePaths([cancel(1), error("host", null), ack("agent", 1)])).toEqual([]);
  });

  it("C-09 agentd may only acknowledge, and only the host may deny", () => {
    const reply = (from: string, status: object) => ({
      from,
      frame: { jsonrpc: "2.0", id: 1, result: status },
    });
    const denied = { status: "denied", code: "handle_expired" };
    const ok = { status: "ok", content: "x", taint: "shareable" };
    expect(issuePaths([cancel(1), reply("agent", denied)])).toEqual([["frames", 1]]);
    expect(issuePaths([cancel(1), reply("agent", ok)])).toEqual([["frames", 1]]);
    expect(issuePaths([finish(1), reply("host", ok)])).toEqual([["frames", 1]]);
    expect(issuePaths([finish(1), reply("host", denied)])).toEqual([]);
  });

  it("only the host may refuse the answer of a run.finish, which then may come again", () => {
    const failed = { status: "failed", code: "invalid_args", content: {}, taint: "shareable" };
    expect(issuePaths([finish(1), reply("host", 1, failed), finish(2), ack("host", 2)])).toEqual(
      [],
    );
    expect(issuePaths([cancel(1), reply("agent", 1, failed)])).toEqual([["frames", 1]]);
    expect(issuePaths([modelCall(1), reply("host", 1, failed)])).toEqual([["frames", 1]]);
  });

  it("C-04 a call hash is local_only: short arguments can be guessed from it", () => {
    const classes = new Set<unknown>();
    const visit = (node: unknown): void => {
      if (typeof node !== "object" || node === null) return;
      for (const [key, child] of Object.entries(node)) {
        if (key === "call_hash") classes.add((child as Record<string, unknown>)[DATA_CLASS_KEY]);
        visit(child);
      }
    };
    for (const spec of [IpcHostRequest, IpcResponse]) visit(z.toJSONSchema(spec));
    expect([...classes]).toEqual(["local_only"]);
  });

  it("request ids are per sender", () => {
    expect(issuePaths([cancel(1), finish(1), ack("agent", 1), ack("host", 1)])).toEqual([]);
  });

  it("an answered id may be used again, as a restarted agentd does; an open one may not", () => {
    expect(issuePaths([cancel(1), ack("agent", 1), cancel(1), ack("agent", 1)])).toEqual([]);
    expect(issuePaths([cancel(1), cancel(1), ack("agent", 1)])).toEqual([["frames", 1]]);
  });

  it("an error from the requester's own side answers nothing", () => {
    expect(issuePaths([cancel(1), error("host", 1), ack("agent", 1)])).toEqual([["frames", 1]]);
  });

  it("a frame its sender may not use is reported at the frame", () => {
    expect(issuePaths([{ ...cancel(1), from: "agent" }])).toEqual([["frames", 0, "frame"]]);
  });
});
