import { Surface, UI_CATALOG, UiState } from "@hn/spec-schema";
import { readFixtureJson } from "@hn/testkit";
import { describe, expect, it } from "vitest";
import { type Drawn, type QueryResult, resolveSurface, type SurfaceCheck } from "./index";

/** Stands for `validateSurface`: the schema alone. */
const check: SurfaceCheck = (body) => {
  const r = Surface.safeParse(body);
  return r.success ? { ok: true, value: r.data } : { ok: false, issues: [{ code: "x", path: [] }] };
};
const region = { locale: "en-GB", timeZone: "UTC" };
const fixture = (name: string) => readFixtureJson<unknown>(`surface/v1/valid/${name}.json`);
const result = (data: unknown): QueryResult => ({ data, dataClass: "shareable" });
type Options = Partial<Parameters<typeof resolveSurface>[1]>;

const resolve = (body: unknown, results: Record<string, QueryResult>, options: Options = {}) => {
  const r = resolveSurface(body, { check, region, results, ...options });
  if (!r.ok) throw new Error(JSON.stringify(r.findings));
  return r;
};
/** One component as the root of a surface that binds to the query `q`. */
const one = (
  component: object,
  data: unknown,
  options: Options = {},
  more: object[] = [],
): Drawn => {
  const components = [{ id: "root", ...component }, ...more];
  const queries = { q: { query: "a-query" } };
  const body = { catalog: "homenode.core@1", title: "T", root: "root", components, queries };
  return resolve(body, { q: result(data) }, options).root;
};
const all = (node: Drawn): Drawn[] => [
  node,
  ...("children" in node ? node.children.flatMap(all) : []),
];

const today: Record<string, QueryResult> = {
  day: {
    data: {
      blocks: [
        { block_type: "sleep", start: "2026-03-02T22:00:00Z", end: "2026-03-03T06:00:00Z" },
        { title: "Gym", start: "2026-03-02T17:30:00+01:00", end: "2026-03-02T17:30:00Z" },
        { title: "Some day" },
      ],
    },
    dataClass: "pseudonymizable",
  },
  focus: {
    ...result({ done_minutes: 45, planned_minutes: 120 }),
    staleSince: "2026-03-02T08:00:00Z",
  },
  tasks: result({
    rows: [
      { id: "t1", title: "<b>Pay</b> rent", due: "2026-03-05T10:00:00Z", effort_minutes: 15 },
      { title: "Pack" },
    ],
  }),
};

describe("resolveSurface", () => {
  it("makes the Today fixture ready to draw", () => {
    const { root, title, dataClass } = resolve(fixture("today"), today);
    expect([title, dataClass]).toEqual(["Today", "pseudonymizable"]);
    const by = new Map(all(root).map((node) => [node.key, node]));
    expect(by.get("agenda")).toEqual({
      component: "Agenda",
      key: "agenda",
      state: "ready",
      empty: "Nothing is planned.",
      more: 0,
      items: [
        { key: "agenda/0", title: "Gym", start: "16:30", end: "17:30" },
        { key: "agenda/1", title: "sleep", start: "22:00", end: "06:00" },
        { key: "agenda/2", title: "Some day" },
      ],
    });
    expect(by.get("focus")).toMatchObject({
      state: "stale",
      staleSince: "2026-03-02T08:00:00Z",
      value: 45,
      max: 120,
    });
    expect(by.get("tasks/0/task-title")).toMatchObject({ text: "<b>Pay</b> rent", state: "ready" });
    expect(by.get("tasks/0/task-due")).toMatchObject({ text: "05/03/2026", tone: "warning" });
    expect(by.get("tasks/0/task-done")).toMatchObject({
      state: "ready",
      command: "complete-task",
      args: { task: "t1" },
    });
    expect(by.get("tasks/1/task-due")).toMatchObject({ text: "", state: "missing" });
  });

  it("C-13 a button whose argument is not there is disabled and has no arguments", () => {
    const button = {
      component: "Button",
      label: "Accept",
      command: "accept-plan",
      args: { plan: { path: "/q/id" }, notify: true },
    };
    expect(one(button, { id: "p1" })).toMatchObject({
      state: "ready",
      args: { plan: "p1", notify: true },
    });
    for (const data of [{}, { id: null }, { id: { a: 1 } }, { id: ["p1"] }]) {
      expect(one(button, data)).toMatchObject({ state: "disabled", args: {} });
    }
  });

  it("C-04 the class is the strictest of the results, also of one that is empty", () => {
    const secret: QueryResult = { data: { blocks: [] }, dataClass: "local_only" };
    expect(resolve(fixture("today"), { ...today, day: secret }).dataClass).toBe("local_only");
    expect(resolve(fixture("today"), {}).dataClass).toBe("shareable");
  });

  it("shows what is missing or empty, never half a value", () => {
    const list = { component: "List", rows: { path: "/q/rows" }, item: "i", empty: "None." };
    const item = [{ component: "Text", id: "i", text: { path: "/title" } }];
    expect(one(list, { rows: [] }, {}, item)).toMatchObject({ state: "empty", children: [] });
    expect(one(list, {}, {}, item)).toMatchObject({ state: "missing", children: [] });
    const progress = {
      component: "Progress",
      label: "P",
      value: { path: "/q/v" },
      max: { path: "/q/m" },
    };
    expect(one(progress, { v: 1, m: 2 })).toMatchObject({ state: "ready" });
    for (const data of [{ v: 1 }, { m: 2 }, { v: "1", m: 2 }, { v: 1, m: 0 }]) {
      expect(one(progress, data)).toMatchObject({ state: "missing" });
    }
    const card = { component: "Card", title: { path: "/q/t" }, children: ["i"] };
    expect(one(card, {}, {}, [{ component: "Text", id: "i", text: "x" }])).toMatchObject({
      state: "missing",
      children: [{ text: "x", state: "ready" }],
    });
  });

  it("holds the limits on rows, text and size", () => {
    const rows = Array.from({ length: 600 }, (_, n) => ({ title: `${n}`, rows: [] as unknown[] }));
    const text = [{ component: "Text", id: "i", text: { path: "/title" } }];
    const list = { component: "List", rows: { path: "/q/rows" }, item: "i", empty: "None." };
    expect(one(list, { rows }, {}, text)).toMatchObject({ children: { length: 50 }, more: 550 });
    expect(one({ ...list, max_rows: 5 }, { rows }, {}, text)).toMatchObject({ more: 595 });
    expect(
      one({ component: "Agenda", rows: { path: "/q/rows" }, empty: "-" }, { rows }),
    ).toMatchObject({
      items: { length: 50 },
      more: 550,
    });
    expect(
      one({ component: "Text", text: { path: "/q/t" } }, { t: "x".repeat(9999) }),
    ).toMatchObject({
      text: `${"x".repeat(1999)}…`,
    });
    // Three lists in each other: 125,000 texts if nothing stopped them. The check refuses such a surface too.
    const deep = rows.map(() => ({ rows: rows.map(() => ({ rows })) }));
    const inner = (id: string, item: string) => ({ ...list, id, item, rows: { path: "/rows" } });
    const root = one({ ...list, item: "a" }, { rows: deep }, {}, [
      inner("a", "b"),
      inner("b", "i"),
      ...text,
    ]);
    expect(all(root)).toHaveLength(2000);
    expect(new Set(all(root).map((n) => n.key)).size).toBe(2000);
  });

  it("ends when the check let a cycle or a missing root pass", () => {
    const loop = [{ component: "Stack", id: "a", children: ["root"] }];
    const root = one({ component: "Stack", children: ["a", "gone"] }, {}, {}, loop);
    expect(all(root)).toHaveLength(16);
    const body = { ...(fixture("words-only") as object), root: "gone" };
    expect(resolveSurface(body, { check, region, results: {} })).toMatchObject({
      ok: false,
      findings: [{ code: "missing_root" }],
    });
  });

  it("does not resolve a surface that fails the check or the registry", () => {
    const failed = resolveSurface({}, { check, region, results: today });
    expect(failed).toMatchObject({ ok: false, findings: [{ code: "x" }] });
    expect(failed).not.toHaveProperty("root");
    const registry = { queries: {}, commands: new Set<string>() };
    expect(resolveSurface(fixture("today"), { check, region, results: today, registry }).ok).toBe(
      false,
    );
  });
});

describe("fallbacks", () => {
  const nothing: Options = { knows: new Set(["Stack", "Text"]) };
  const without = (...names: string[]): Options => ({
    knows: new Set(Object.keys(UI_CATALOG).filter((name) => !names.includes(name))),
  });

  it.each(["today", "approval-card"])("%s: a client with Stack and Text draws it all", (name) => {
    const { root } = resolve(fixture(name), today, nothing);
    const nodes = all(root);
    expect(new Set(nodes.map((n) => n.component))).toEqual(new Set(["Stack", "Text"]));
    expect(new Set(nodes.map((n) => n.key)).size).toBe(nodes.length);
    for (const { state } of nodes) expect(UiState.options).toContain(state);
  });

  it("an Agenda becomes a List with an item made for it", () => {
    const { root } = resolve(fixture("today"), today, without("Agenda"));
    const list = all(root).find((n) => n.key === "agenda");
    expect(list).toMatchObject({ component: "List", state: "ready", empty: "Nothing is planned." });
    expect(all(list as Drawn).flatMap((n) => (n.component === "Text" ? [n.text] : []))).toEqual([
      "16:30–17:30",
      "Gym",
      "22:00–06:00",
      "sleep",
      "Some day",
    ]);
  });

  it("a Progress becomes a Stat, and then a Text", () => {
    const progress = { component: "Progress", label: "Focus", value: { path: "/q/v" }, max: 1500 };
    expect(one(progress, { v: 45 }, without("Progress"))).toMatchObject({
      component: "Stat",
      label: "Focus",
      value: "45 / 1,500",
    });
    expect(one(progress, { v: 45 }, nothing)).toMatchObject({ text: "Focus: 45 / 1,500" });
    expect(one(progress, {}, nothing)).toMatchObject({ text: "Focus: –", state: "missing" });
  });

  it("an empty List keeps its words, and a long one says how many rows it left out", () => {
    const list = {
      component: "List",
      rows: { path: "/q" },
      item: "i",
      empty: "None.",
      max_rows: 1,
    };
    const item = [{ component: "Text", id: "i", text: "x" }];
    const texts = (data: unknown) =>
      all(one(list, data, nothing, item)).flatMap((n) => (n.component === "Text" ? [n.text] : []));
    expect(texts([])).toEqual(["None."]);
    expect(texts([{}, {}, {}])).toEqual(["x", "+2"]);
  });

  it("C-13 a Button becomes words that cannot be pressed", () => {
    const button = { component: "Button", label: "Accept", command: "accept-plan" };
    const drawn = one(button, {}, nothing);
    expect(drawn).toMatchObject({ component: "Text", text: "Accept" });
    expect(drawn).not.toHaveProperty("command");
  });
});
