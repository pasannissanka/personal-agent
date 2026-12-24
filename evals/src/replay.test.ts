import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { EvalCase, Gate, SuiteId, Threshold } from "./index";
import { replay } from "./replay";
import { loadSuites, type Suite } from "./suites";
import { parseThresholds } from "./thresholds";

const item = (suite: SuiteId, id: string): EvalCase => ({
  id,
  suite,
  synthetic: true,
  tags: [],
  input: {},
  expect: {},
});
const threshold = (id: string, gates: Gate[]): Threshold => ({
  id,
  suite: "routing",
  metric: "m",
  op: "==",
  value: 0,
  gates,
  source: "plan",
});
const suites = (cassettes: string[]): Suite[] => [
  { id: "routing", cases: [item("routing", "r-1"), item("routing", "r-2")], cassettes: [] },
  { id: "merge", cases: [item("merge", "m-1")], cassettes },
];
const thresholds = [threshold("on-pr", ["pr"]), threshold("at-night", ["nightly"])];

describe("replay", () => {
  it("passes without cassettes and says that nothing was measured", () => {
    const report = replay(suites([]), thresholds);
    const text = report.lines.join("\n");
    expect(report.status).toBe("pass");
    expect(report.lines).toContainEqual(expect.stringMatching(/routing.*\b2\b/));
    expect(report.lines).toContainEqual(expect.stringMatching(/merge.*\b1\b/));
    expect(text).toMatch(/not measured/i);
    expect(report.lines.at(-1)).toMatch(/nothing was measured/i);
    expect(text).toContain("on-pr");
    expect(text).not.toContain("at-night");
  });

  it("fails and names a suite that has cassettes, because no scorer can read them", () => {
    const report = replay(suites(["one.json"]), thresholds);
    expect(report.status).toBe("fail");
    expect(report.lines).toContainEqual(expect.stringMatching(/merge.*(cassette|scorer)/i));
  });

  it("works with empty suites", () => {
    expect(replay([], []).status).toBe("pass");
    expect(replay([{ id: "skills", cases: [], cassettes: [] }], []).status).toBe("pass");
  });

  it("passes over the repository's suites and thresholds", () => {
    const root = fileURLToPath(new URL("..", import.meta.url));
    const json = readFileSync(new URL("../thresholds.json", import.meta.url), "utf8");
    const parsed = parseThresholds(JSON.parse(json) as unknown);
    expect(replay(loadSuites(root), parsed.thresholds).status).toBe("pass");
  });
});
