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

describe("ipc-cassette", () => {
  it("every IPC method occurs in a valid cassette", () => {
    const seen = new Set(all().flatMap((c) => c.frames.map((f) => f.frame.method)));
    const methods = [...HOST_TO_AGENT_METHODS, ...AGENT_TO_HOST_METHODS];
    expect(methods.filter((m) => !seen.has(m))).toEqual([]);
  });

  it("every valid cassette is authored (there is no recorder yet)", () => {
    expect(all().map((c) => c.source)).toEqual(all().map(() => "authored"));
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
