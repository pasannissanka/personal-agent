import { Surface } from "@hn/spec-schema";
import { readFixtureJson } from "@hn/testkit";
import { describe, expect, it } from "vitest";
import { lintSurface, type SurfaceCheck, type SurfaceRegistry } from "./index";

/** Stands for `validateSurface`, which this package cannot import (C-24): the schema alone. */
const check: SurfaceCheck = (body) => {
  const r = Surface.safeParse(body);
  if (r.success) return { ok: true, value: r.data };
  const issues = r.error.issues.map((i) => ({ code: i.code, path: i.path as (string | number)[] }));
  return { ok: false, issues };
};
const registry: SurfaceRegistry = {
  queries: {
    "plan-blocks": {
      fields: { blocks: { rows: { fields: { start: "value", end: "value", title: "value" } } } },
    },
    "focus-time": { fields: { done_minutes: "value", planned_minutes: "value" } },
    "open-tasks": {
      fields: {
        count: "value",
        rows: {
          rows: {
            fields: { id: "value", title: "value", due: "value", effort_minutes: "value" },
          },
        },
      },
    },
    "next-plan": {
      fields: { id: "value", title: "value", start: "value", amount: "value", currency: "value" },
    },
  },
  commands: new Set(["complete-task", "accept-plan", "refuse-plan"]),
};
type Component = Record<string, unknown>;
const surface = (...components: Component[]) => ({
  catalog: "homenode.core@1",
  title: "Test",
  root: "root",
  components: [
    { component: "Stack", id: "root", children: components.map((c) => c.id) },
    ...components,
  ],
  queries: { tasks: { query: "open-tasks" }, next: { query: "next-plan" } },
});
const findings = (body: unknown, use: SurfaceRegistry | undefined = registry) => {
  const r = lintSurface(body, { check, registry: use });
  return r.ok ? [] : r.findings;
};
const text = (path: string, format?: string) => ({
  component: "Text",
  id: "t",
  text: { path, ...(format ? { format } : {}) },
});

describe("lintSurface", () => {
  it.each(["today", "approval-card", "words-only"])("accepts the %s fixture", (name) => {
    const body = readFixtureJson<Surface>(`surface/v1/valid/${name}.json`);
    expect(lintSurface(body, { check, registry })).toEqual({ ok: true, value: body });
  });

  it("finds an unknown query once, and names the known ones", () => {
    const body = surface(text("/gone/a"), { ...text("/gone/b"), id: "u" });
    const queries = { ...body.queries, gone: { query: "closed-tasks" } };
    expect(findings({ ...body, queries })).toEqual([
      {
        code: "unknown_query",
        path: ["queries", "gone", "query"],
        hint: "Use one of: plan-blocks, focus-time, open-tasks, next-plan.",
      },
    ]);
  });

  it("finds an unknown command", () => {
    const button = { component: "Button", id: "b", label: "Go", command: "send-money" };
    expect(findings(surface(button))).toEqual([
      {
        code: "unknown_command",
        path: ["components", 1, "command"],
        component: "b",
        hint: "Use one of: complete-task, accept-plan, refuse-plan.",
      },
    ]);
  });

  it("finds an unknown format, and names the known ones", () => {
    const hint = "Use one of: date, time, duration, number, money.";
    const stat = { component: "Stat", id: "s", label: "x", value: text("/a", "percent").text };
    for (const [component, prop] of [
      [text("/tasks/count", "percent"), "text"],
      [stat, "value"],
    ] as const) {
      expect(findings(surface(component))).toEqual([
        { code: "unknown_format", path: ["components", 1, prop, "format"], hint },
      ]);
    }
  });

  it.each([
    [text("/tasks/total"), ["text", "path"], "Use one of: count, rows."],
    [
      {
        component: "Progress",
        id: "t",
        label: "x",
        value: { path: "/tasks/count" },
        max: { path: "/tasks/max" },
      },
      ["max", "path"],
      "Use one of: count, rows.",
    ],
    [
      {
        component: "Button",
        id: "t",
        label: "x",
        command: "accept-plan",
        args: { plan: { path: "/next/plan" } },
      },
      ["args", "plan", "path"],
      "Use one of: id, title, start, amount, currency.",
    ],
    [text("/tasks/constructor"), ["text", "path"], "Use one of: count, rows."],
    [text("/tasks/count/digits"), ["text", "path"], "There is none to use here."],
  ])("finds a field that the query does not have: %j", (component, path, hint) => {
    expect(findings(surface(component))).toEqual([
      { code: "unknown_field", path: ["components", 1, ...path], component: "t", hint },
    ]);
  });

  it("checks the pointers of an item against the row", () => {
    const list = (path: string) => ({
      component: "List",
      id: "l",
      rows: { path },
      item: "t",
      empty: "None.",
    });
    const body = (rows: string, item: string) => ({
      ...surface(list(rows)),
      components: [{ component: "Stack", id: "root", children: ["l"] }, list(rows), text(item)],
    });
    expect(findings(body("/tasks/rows", "/title"))).toEqual([]);
    expect(findings(body("/tasks/rows", "/name"))).toMatchObject([
      {
        code: "unknown_field",
        component: "t",
        hint: "Use one of: id, title, due, effort_minutes.",
      },
    ]);
    // Only the list is wrong. What is in its rows is not known.
    expect(findings(body("/tasks/count", "/name"))).toMatchObject([
      { code: "wrong_shape", component: "l", hint: "Use a path that leads to rows." },
    ]);
  });

  it("finds rows and records where one value is needed, and an Agenda without a start", () => {
    expect(findings(surface(text("/tasks/rows")))).toMatchObject([{ code: "wrong_shape" }]);
    expect(findings(surface(text("/tasks/rows/0")))).toMatchObject([
      { code: "wrong_shape", hint: expect.stringContaining("id, title, due") },
    ]);
    const agenda = { component: "Agenda", id: "a", rows: { path: "/tasks/rows" }, empty: "None." };
    expect(findings(surface(agenda))).toMatchObject([{ code: "wrong_shape", component: "a" }]);
  });

  it("finds money without a currency beside it", () => {
    expect(findings(surface(text("/next/amount", "money")))).toEqual([]);
    expect(findings(surface(text("/tasks/count", "money")))).toMatchObject([
      { code: "no_currency", path: ["components", 1, "text", "format"] },
    ]);
  });

  it("gives each finding of the check a hint, and asks the registry nothing", () => {
    const issues = ["missing_root", "used_twice", "constructor"].map((code) => ({
      code,
      path: [],
    }));
    const r = lintSurface({}, { check: () => ({ ok: false, issues }), registry });
    if (r.ok) throw new Error("passed");
    for (const { hint } of r.findings) expect(hint).toMatch(/^[A-Z].+\.$/);
    expect(r.findings).toHaveLength(3);
  });

  it("without a registry, only the check runs", () => {
    expect(lintSurface(surface(text("/tasks/gone")), { check }).ok).toBe(true);
  });
});
