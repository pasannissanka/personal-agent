import { describe, expect, it, vi } from "vitest";
import type { EvalCase } from "./index";
import { type LiveResult, liveBudget, runLive } from "./live";

const refusal = (env: Record<string, string | undefined>): string => {
  const result = liveBudget(env);
  return "refused" in result ? result.refused : "";
};

describe("liveBudget", () => {
  it.each([undefined, "", "replay", "LIVE", " live "])("refuses HN_EVAL_MODE %j", (mode) => {
    const text = refusal({ HN_EVAL_MODE: mode, EVAL_BUDGET_USD: "6" });
    expect(text).toContain("HN_EVAL_MODE");
    expect(text).toBe(refusal({ EVAL_BUDGET_USD: "6" }));
  });

  it.each([undefined, "", "  ", "0", "-1", "NaN", "Infinity", "6usd", "0x10", "1e3"])(
    "refuses EVAL_BUDGET_USD %j with a fixed text",
    (usd) => {
      const text = refusal({ HN_EVAL_MODE: "live", EVAL_BUDGET_USD: usd });
      expect(text).toContain("EVAL_BUDGET_USD");
      expect(text).toBe(refusal({ HN_EVAL_MODE: "live" }));
    },
  );

  it.each([
    ["6", 6],
    ["0.5", 0.5],
  ])("reads the plain decimal %s", (text, usd) => {
    expect(liveBudget({ HN_EVAL_MODE: "live", EVAL_BUDGET_USD: text })).toEqual({ usd });
  });
});

const cases: EvalCase[] = ["r-1", "r-2", "r-3"].map((id) => ({
  id,
  suite: "routing",
  synthetic: true,
  tags: [],
  input: {},
  expect: {},
}));
const ok = (usd: number): LiveResult => ({ usd, passed: true });
const bad = (usd: number): LiveResult => ({ usd, passed: false });

describe("runLive", () => {
  // results per case, budget, status, cases started, USD spent as reported
  it.each<[string, LiveResult[], number, string, number, RegExp]>([
    ["all passed", [ok(0.5), ok(0.5), ok(0.25)], 6, "pass", 3, /\b1\.25\b/],
    ["one failed", [ok(0.5), bad(0.5), ok(0.25)], 6, "fail", 3, /\b1\.25\b/],
    ["budget used early", [ok(1.25), ok(1.25), ok(1)], 2.5, "incomplete", 2, /\b2\.50?\b/],
    ["budget used by the last", [ok(1), ok(1), ok(0.5)], 2.5, "incomplete", 3, /\b2\.50?\b/],
    ["failed and over budget", [bad(3.25), ok(1), ok(1)], 2.5, "incomplete", 1, /\b3\.25\b/],
    ["negative cost", [ok(-1), ok(1), ok(1)], 7.5, "incomplete", 1, /\b7\.50?\b/],
    ["NaN cost", [ok(Number.NaN), ok(1), ok(1)], 7.5, "incomplete", 1, /\b7\.50?\b/],
    ["infinite cost", [ok(1 / 0), ok(1), ok(1)], 7.5, "incomplete", 1, /\b7\.50?\b/],
  ])("%s", async (_name, results, budget, status, started, spent) => {
    let next = 0;
    const run = vi.fn(async (_item: EvalCase) => results[next++] as LiveResult);
    const report = await runLive(cases, budget, run);
    expect(report.status).toBe(status);
    expect(run.mock.calls.map(([c]) => c.id)).toEqual(cases.slice(0, started).map((c) => c.id));
    expect(report.lines.join("\n")).toMatch(new RegExp(`\\b${started}\\b.*\\b3\\b`));
    expect(report.lines.join("\n")).toMatch(spent);
  });

  it("adds up small costs exactly", async () => {
    const ten = Array.from({ length: 10 }, () => cases[0] as EvalCase);
    const report = await runLive(ten, 1, async () => ok(0.1));
    expect(report.status).toBe("incomplete");
    expect(report.lines.join("\n")).toContain("1 of 1 USD");
  });

  it("starts a case only after the one before has finished", async () => {
    let running = 0;
    let most = 0;
    await runLive(cases, 6, async () => {
      most = Math.max(most, ++running);
      await Promise.resolve();
      running--;
      return ok(0);
    });
    expect(most).toBe(1);
  });

  it("is incomplete with no cases", async () => {
    const run = vi.fn(async () => ok(0));
    expect((await runLive([], 6, run)).status).toBe("incomplete");
    expect(run).not.toHaveBeenCalled();
  });

  it("tells each case what is left of the budget", async () => {
    const run = vi.fn(async (_item: EvalCase, _leftUsd: number) => ok(0.1));
    await runLive(cases, 0.3, run);
    expect(run.mock.calls.map(([, left]) => left)).toEqual([0.3, 0.2, 0.1]);
  });

  it("ends with a case that stopped, counts its cost and names its code", async () => {
    const run = vi.fn(async () => ({ usd: 0.5, passed: false, stopped: "llm.refused" }));
    const report = await runLive(cases, 6, run);
    expect(report.status).toBe("incomplete");
    expect(run).toHaveBeenCalledTimes(1);
    expect(report.lines[0]).toMatch(/1 of 3 cases ran, 0 failed, 0\.5 of 6 USD/);
    expect(report.lines).toContain("case r-1 stopped: llm.refused");
  });

  it("stops at a thrown error and does not repeat its message (C-21)", async () => {
    const run = vi.fn(async (): Promise<LiveResult> => {
      throw new Error("SENTINEL-secret");
    });
    const report = await runLive(cases, 6, run);
    expect(report.status).toBe("incomplete");
    expect(run).toHaveBeenCalledTimes(1);
    expect(report.lines.join("\n")).not.toContain("SENTINEL");
  });
});
