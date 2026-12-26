import { listFixtures, readFixtureJson } from "@hn/testkit";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { DATA_CLASS_KEY, SolveRequest, SolveResult } from "./index";

// WS01-P2-02: one solve request from hostd to engined, and its result.

type Doc = Record<string, unknown>;
const SPECS = { "solve-request": SolveRequest, "solve-result": SolveResult } as const;
const IDS = ["solve-request", "solve-result"] as const;

const cases = (kind: "valid" | "invalid") =>
  IDS.flatMap((id) =>
    listFixtures(`${id}/v0/${kind}`)
      .filter((file) => file.endsWith(".json") && !file.endsWith(".expect.json"))
      .map((file) => [`${id}/v0/${kind}/${file}`, id] as const),
  );
const request = () =>
  readFixtureJson<SolveRequest>("solve-request/v0/valid/two-days-with-rules.json");
/** Every property schema anywhere in an emitted JSON Schema, with its name. */
const properties = (schema: unknown): [string, Doc][] => {
  if (typeof schema !== "object" || schema === null) return [];
  const own = Object.entries((schema as { properties?: Record<string, Doc> }).properties ?? {});
  return [...own, ...Object.values(schema).flatMap(properties)];
};

const placed = (n: number, reasons = 0) => ({
  id: `t${n}`,
  start: 0,
  reasons: Array.from({ length: reasons }, () => ({ code: "window" })),
});

describe("solver contract", () => {
  it.each(cases("valid"))("accepts %s", (path, id) => {
    expect(SPECS[id].safeParse(readFixtureJson(path)).error?.issues ?? []).toEqual([]);
  });

  it.each(cases("invalid"))("rejects %s", (path, id) => {
    const { refine: _, ...want } = readFixtureJson<Doc>(path.replace(/\.json$/, ".expect.json"));
    const issues = SPECS[id].safeParse(readFixtureJson(path)).error?.issues ?? [];
    expect(issues.map(({ code, path }) => ({ code, path }))).toContainEqual(want);
  });

  it.each(IDS)("C-04 every property of %s has a data class", (id) => {
    const found = properties(z.toJSONSchema(SPECS[id], { target: "draft-2020-12" }));
    expect(found.length).toBeGreaterThan(0);
    expect(found.filter(([, schema]) => !(DATA_CLASS_KEY in schema)).map(([name]) => name)).toEqual(
      [],
    );
  });

  const many = <T>(count: number, make: (n: number) => T) =>
    Array.from({ length: count }, (_, n) => make(n));
  const span = { start: 0, minutes: 1 };
  const task = {
    id: "t0",
    minutes: 1,
    windows: [span],
    required: false,
    priority: 1,
  };
  const small = {
    engine: "schedule",
    seed: 0,
    horizon: 44_640,
    fixed: [],
    tasks: [task],
    rules: [],
  };

  it.each<[string, Doc, (string | number)[]]>([
    ["seed", { seed: 2 ** 31 }, ["seed"]],
    ["start", { fixed: [{ ...span, id: "f", start: 44_641 }] }, ["fixed", 0, "start"]],
    ["minutes", { tasks: [{ ...task, minutes: 44_641 }] }, ["tasks", 0, "minutes"]],
    ["priority", { tasks: [{ ...task, priority: 0 }] }, ["tasks", 0, "priority"]],
    ["fixed", { fixed: many(513, (n) => ({ ...span, id: `f${n}` })) }, ["fixed"]],
    ["tasks", { tasks: many(129, (n) => ({ ...task, id: `t${n}` })) }, ["tasks"]],
    ["windows", { tasks: [{ ...task, windows: many(65, () => span) }] }, ["tasks", 0, "windows"]],
    [
      "gap tasks",
      { rules: [{ kind: "gap", id: "r", minutes: 1, tasks: many(129, (n) => `t${n}`) }] },
      ["rules", 0, "tasks"],
    ],
    [
      "rules",
      { rules: many(65, (n) => ({ kind: "order", id: `r${n}`, before: "a", after: "b" })) },
      ["rules"],
    ],
  ])("C-08 refuses a request one over the limit: %s", (_, patch, path) => {
    expect(SolveRequest.safeParse(small).success).toBe(true);
    const issues = SolveRequest.safeParse({ ...small, ...patch }).error?.issues ?? [];
    expect(issues.filter(({ code }) => code !== "custom").map((issue) => issue.path)).toEqual([
      path,
    ]);
  });

  it.each<[string, Doc, (string | number)[]]>([
    ["reasons", { placed: [placed(0, 17)] }, ["placed", 0, "reasons"]],
    ["placed", { placed: many(129, (n) => placed(n)) }, ["placed"]],
    ["unplaced", { unplaced: many(129, (n) => ({ id: `t${n}` })) }, ["unplaced"]],
  ])("C-08 refuses a result one over the limit: %s", (_, patch, path) => {
    const result = { status: "solved", optimal: true, placed: [], unplaced: [], ...patch };
    expect(SolveResult.safeParse(result).error?.issues.map((issue) => issue.path)).toEqual([path]);
  });

  it("C-08 refuses a conflict one over the limit", () => {
    const conflict = many(705, (n) => `x${n}`);
    expect(SolveResult.safeParse({ status: "infeasible", conflict }).success).toBe(false);
  });

  it("refuses a gap rule that names no task of the request, and an id twice in unplaced", () => {
    const rules = [{ kind: "gap", id: "r", minutes: 1, tasks: ["t0", "t1"] }];
    expect(SolveRequest.safeParse({ ...small, rules }).success).toBe(false);
    const unplaced = [{ id: "t0" }, { id: "t0" }];
    const result = { status: "solved", optimal: true, placed: [], unplaced };
    expect(SolveResult.safeParse(result).success).toBe(false);
  });

  it("a conflict can name everything in the largest request", () => {
    const base = request();
    const ids = (prefix: string, count: number) =>
      Array.from({ length: count }, (_, n) => `${prefix}-${n}`);
    const [fixed] = base.fixed;
    const [task] = base.tasks;
    const largest = {
      ...base,
      fixed: ids("f", 512).map((id) => ({ ...fixed, id })),
      tasks: ids("t", 128).map((id) => ({ ...task, id })),
      rules: ids("r", 64).map((id) => ({ kind: "order", id, before: "t-0", after: "t-1" })),
    };
    expect(SolveRequest.safeParse(largest).success).toBe(true);
    const conflict = [...largest.fixed, ...largest.tasks, ...largest.rules].map(({ id }) => id);
    expect(SolveResult.safeParse({ status: "infeasible", conflict }).success).toBe(true);
  });
});
