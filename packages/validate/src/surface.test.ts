import type { Surface } from "@hn/spec-schema";
import { readFixtureJson } from "@hn/testkit";
import { describe, expect, it } from "vitest";
import { validateSurface } from "./index";

type Component = Record<string, unknown> & { id: string };
const text = (id: string): Component => ({ component: "Text", id, text: "Hello" });
const stack = (id: string, ...children: string[]): Component => ({
  component: "Stack",
  id,
  children,
});
const list = (id: string, item: string, rest = {}): Component => ({
  component: "List",
  id,
  rows: { path: "/tasks/rows" },
  item,
  empty: "Nothing.",
  ...rest,
});
const surface = (...components: Component[]) => ({
  catalog: "homenode.core@1",
  title: "Test",
  root: "root",
  components,
  queries: { tasks: { query: "open-tasks" } },
});
const issues = (body: unknown) => {
  const r = validateSurface(body);
  return r.ok ? [] : r.issues;
};

describe("validateSurface", () => {
  it.each(["today", "approval-card", "words-only"])("accepts the %s fixture", (name) => {
    const body = readFixtureJson<Surface>(`surface/v1/valid/${name}.json`);
    expect(validateSurface(body)).toEqual({ ok: true, value: body });
  });

  it("finds a missing root", () => {
    expect(issues(surface(text("other")))).toContainEqual({
      code: "missing_root",
      path: ["root"],
      component: "root",
    });
  });

  it.each([
    ["children", surface(stack("root", "a", "gone"), text("a")), ["children", 1]],
    ["item", surface(list("root", "gone")), ["item"]],
  ])("finds an id in %s that does not exist", (_, body, path) => {
    expect(issues(body)).toEqual([
      { code: "unknown_component", path: ["components", 0, ...path], component: "root" },
    ]);
  });

  it("finds two components with one id", () => {
    expect(issues(surface(stack("root", "a"), text("a"), text("a")))).toEqual([
      { code: "duplicate_component", path: ["components", 2, "id"], component: "a" },
    ]);
  });

  it.each([
    ["by one parent", surface(stack("root", "a", "a"), text("a")), 0, "root", 1],
    ["by two", surface(stack("root", "a", "b"), text("a"), stack("b", "a")), 2, "b", 0],
  ])("finds a component used twice %s", (_, body, at, component, child) => {
    expect(issues(body)).toEqual([
      { code: "used_twice", path: ["components", at, "children", child], component },
    ]);
  });

  it.each([
    ["itself", surface(stack("root", "root")), 0, "root"],
    ["the root", surface(stack("root", "a"), stack("a", "root")), 1, "a"],
    ["a part of the tree", surface(stack("root", "a"), stack("a", "b"), stack("b", "a")), 2, "b"],
    ["nothing drawn", surface(text("root"), stack("a", "b"), stack("b", "a")), 2, "b"],
  ])("finds a cycle through %s", (_, body, at, component) => {
    expect(issues(body)).toEqual([
      { code: "cycle", path: ["components", at, "children", 0], component },
    ]);
  });

  it("finds a component that is never drawn, once for each part that hangs loose", () => {
    expect(issues(surface(text("root"), stack("a", "b"), text("b")))).toEqual([
      { code: "unused_component", path: ["components", 1], component: "a" },
    ]);
  });

  it("finds a tree that is too deep, and names the first component past the limit", () => {
    const chain = (depth: number) =>
      surface(
        ...Array.from({ length: depth }, (_, n) => {
          const id = n === 0 ? "root" : `c${n + 1}`;
          return n + 1 === depth ? text(id) : stack(id, `c${n + 2}`);
        }),
      );
    expect(issues(chain(16))).toEqual([]);
    for (const depth of [17, 256]) {
      expect(issues(chain(depth))).toEqual([
        { code: "too_deep", path: ["components", 16], component: "c17" },
      ]);
    }
  });

  it("finds lists in lists that draw too much, and names the one that passes the limit", () => {
    const nested = (max_rows: number) =>
      surface(
        list("root", "outer"),
        list("outer", "inner", { rows: { path: "/subtasks" }, max_rows }),
        text("inner"),
      );
    expect(issues(nested(38))).toEqual([]); // 1 + 50 * (1 + 38)
    expect(issues(nested(39))).toEqual([
      { code: "too_large", path: ["components", 0], component: "root" },
    ]);
    const agenda = { component: "Agenda", id: "a", rows: { path: "/blocks" }, empty: "Nothing." };
    expect(issues(surface(list("root", "a"), agenda))).toMatchObject([
      { code: "too_large", component: "root" },
    ]);
  });

  it("finds more than 32 queries", () => {
    const queries = (n: number) =>
      Object.fromEntries(Array.from({ length: n }, (_, i) => [`q${i}`, { query: "open-tasks" }]));
    expect(issues({ ...surface(text("root")), queries: queries(32) })).toEqual([]);
    expect(issues({ ...surface(text("root")), queries: queries(33) })).toEqual([
      { code: "too_large", path: ["queries"] },
    ]);
  });

  it("finds more than 16 arguments of a query or a command", () => {
    const args = (n: number) =>
      Object.fromEntries(Array.from({ length: n }, (_, i) => [`a${i}`, i]));
    const body = (n: number) => ({
      ...surface({ component: "Button", id: "root", label: "Go", command: "go", args: args(n) }),
      queries: { tasks: { query: "open-tasks", args: args(n) } },
    });
    expect(issues(body(16))).toEqual([]);
    expect(issues(body(17))).toEqual([
      { code: "too_large", path: ["queries", "tasks", "args"] },
      { code: "too_large", path: ["components", 0, "args"], component: "root" },
    ]);
  });

  describe("pointers", () => {
    const button = (path: string) => ({
      component: "Button",
      id: "b",
      label: "Done",
      command: "complete-task",
      args: { path: "a name", count: 1, task: { path } },
    });
    const at = (n: number, ...path: string[]) => ["components", n, ...path, "path"];

    it.each(["/gone/title", "/", "/constructor", "/__proto__/x", "/tasks~1rows"])(
      "%s names no query of the surface",
      (path) => {
        const shown = { component: "Text", id: "t", text: { path } };
        expect(issues(surface(stack("root", "t", "b"), shown, button(path)))).toEqual([
          { code: "undeclared_query", path: at(1, "text"), component: "t" },
          { code: "undeclared_query", path: at(2, "args", "task"), component: "b" },
        ]);
      },
    );

    it("lead into the row inside an item, and into a query again for the list itself", () => {
      expect(issues(surface(list("root", "b"), button("/id")))).toEqual([]);
      const rows = { rows: { path: "/gone" } };
      expect(issues(surface(list("root", "b", rows), button("/id")))).toEqual([
        { code: "undeclared_query", path: at(0, "rows"), component: "root" },
      ]);
    });
  });

  it("names the component in a finding about its shape, when it has a readable id", () => {
    expect(issues(surface(stack("root", "a"), { ...text("a"), tone: "#ff0000" }))).toEqual([
      { code: "invalid_value", path: ["components", 1, "tone"], component: "a" },
    ]);
    expect(issues(surface({ ...text("<b>root</b>") }))).toEqual([
      { code: "invalid_format", path: ["components", 0, "id"] },
    ]);
  });

  it("C-15 returns the checked value, without a hidden __proto__ key", () => {
    const body: unknown = JSON.parse(
      JSON.stringify(surface(text("root"))).replace('"queries":{', '"queries":{"__proto__":{},'),
    );
    const r = validateSurface(body);
    expect(r.ok).toBe(true);
    if (r.ok) expect(Object.keys(r.value.queries)).toEqual(["tasks"]);
  });

  it.each([null, undefined, 1, "x", [], {}, { components: [null, 1, []] }])(
    "never throws on %j",
    (body) => {
      expect(issues(body).length).toBeGreaterThan(0);
    },
  );

  it("ends with at most 100 findings for any graph, and accepts only trees", () => {
    // A small generator with a fixed seed: the same graphs on every run.
    let seed = 7;
    const next = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return Math.floor((seed / 2147483648) * n);
    };
    let accepted = 0;
    for (let run = 0; run < 2000; run++) {
      const size = 1 + next(run % 10 === 0 ? 200 : 4);
      const id = (n: number) => (n === 0 ? "root" : `c${n}`);
      const graph = Array.from({ length: size }, (_, n) =>
        next(2) === 0
          ? text(id(n))
          : stack(id(n), ...Array.from({ length: 1 + next(3) }, () => id(next(size + 1)))),
      );
      const found = issues(surface(...graph));
      expect(found.length).toBeLessThanOrEqual(100);
      if (found.length > 0) continue;
      accepted++;
      const used = graph.flatMap((c) => (c.children as string[] | undefined) ?? []);
      expect(used.sort()).toEqual(
        graph
          .slice(1)
          .map((c) => c.id)
          .sort(),
      );
    }
    expect(accepted).toBeGreaterThan(50);
  });
});
