import type { DataClass } from "@hn/spec-schema";
import { describe, expect, it } from "vitest";
import { type QueryResult, readRows, readText, readValue, type Scope } from "./index";

const result = (data: unknown, dataClass: DataClass = "shareable"): QueryResult => ({
  data,
  dataClass,
});
const task = { title: "Water the plants", "a/b": 1, "m~n": 2, "": 3, done: false, due: null };
const scope: Scope = {
  queries: {
    tasks: result({ rows: [task, { title: "Pack" }], count: 2, none: [] }, "local_only"),
    old: { ...result({ count: 1, rows: [task], none: [] }), staleSince: "2026-03-02T08:00:00Z" },
  },
};
const region = { locale: "en-GB", timeZone: "UTC" };

describe("readValue", () => {
  it.each([
    ["/tasks/count", 2],
    ["/tasks/rows/1/title", "Pack"],
    ["/tasks/rows/0/a~1b", 1],
    ["/tasks/rows/0/m~0n", 2],
    ["/tasks/rows/0/", 3],
    ["/tasks/rows/0/done", false],
  ])("%s finds its value", (path, value) => {
    expect(readValue(scope, path)).toEqual({ state: "ready", value, dataClass: "local_only" });
  });

  it.each([
    "/gone",
    "/tasks/gone",
    "/tasks/rows/2",
    "/tasks/rows/00",
    "/tasks/rows/-",
    "/tasks/rows/length",
    "/tasks/rows/0/title/length",
    "/tasks/rows/0/due",
    "/tasks/count/toFixed",
    "/",
    "",
    "tasks/count",
    "/tasks/~2",
  ])("%j is missing", (path) => {
    expect(readValue(scope, path)).toEqual({ state: "missing" });
  });

  it("leads into the row inside an item", () => {
    const row: Scope = { row: result(task, "pseudonymizable") };
    expect(readValue(row, "/title")).toEqual({
      state: "ready",
      value: "Water the plants",
      dataClass: "pseudonymizable",
    });
    expect(readValue(row, "/tasks/count")).toEqual({ state: "missing" });
  });

  it("gives old data with its time", () => {
    expect(readValue(scope, "/old/count")).toEqual({
      state: "stale",
      value: 1,
      dataClass: "shareable",
      staleSince: "2026-03-02T08:00:00Z",
    });
    expect(readValue(scope, "/old/gone")).toEqual({ state: "missing" });
  });

  it("C-04 takes the class from the result, not from a field that claims one", () => {
    const queries = {
      q: result({ v: 1, dataClass: "shareable", data_class: "shareable" }, "local_only"),
    };
    expect(readValue({ queries }, "/q/v")).toMatchObject({ dataClass: "local_only" });
    expect(readText({ queries }, { path: "/q/v" }, region)).toMatchObject({
      dataClass: "local_only",
    });
  });

  it("finds only what JSON holds, wherever the pointer goes, and never throws", () => {
    const names = Object.getOwnPropertyNames;
    const inherited = [Object.prototype, Array.prototype, String.prototype, Number.prototype]
      .flatMap((p) => names(p))
      .filter((name) => !/^\d+$/.test(name));
    const steps = [...inherited, "tasks", "rows", "0", "1", "title", "count", "old", "", "~", "%"];
    let seed = 11; // Fixed, so every run takes the same paths.
    const next = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return Math.floor((seed / 2147483648) * n);
    };
    let found = 0;
    for (let run = 0; run < 20_000; run++) {
      const pick = () => (next(2) ? steps.at(-1 - next(10)) : steps[next(steps.length)]) ?? "";
      const path = Array.from({ length: 1 + next(4) }, () => `/${pick()}`).join("");
      const read = readValue(scope, path);
      if (read.state === "missing") continue;
      found++;
      const parts = path.slice(1).split("/");
      for (const part of parts) expect(inherited, path).not.toContain(part);
      expect(typeof read.value).not.toBe("function");
    }
    expect(found).toBeGreaterThan(100);
  });

  it("does not run a getter", () => {
    const data = Object.defineProperty({}, "x", {
      enumerable: true,
      get: () => {
        throw new Error("ran");
      },
    });
    expect(readValue({ row: result(data) }, "/x")).toEqual({ state: "missing" });
  });
});

describe("readRows", () => {
  it("gives each row as the scope of an item, with class and age", () => {
    const read = readRows(scope, "/old/rows");
    expect(read).toMatchObject({ state: "stale", staleSince: "2026-03-02T08:00:00Z" });
    if (read.state !== "stale") return;
    expect(read.value).toHaveLength(1);
    const [row] = read.value;
    expect(row && readValue({ row }, "/title")).toEqual({
      state: "stale",
      value: "Water the plants",
      dataClass: "shareable",
      staleSince: "2026-03-02T08:00:00Z",
    });
  });

  it("tells no rows from no list", () => {
    expect(readRows(scope, "/tasks/none")).toEqual({ state: "empty" });
    expect(readRows(scope, "/old/none")).toEqual({
      state: "empty",
      staleSince: "2026-03-02T08:00:00Z",
    });
    expect(readRows(scope, "/tasks/gone")).toEqual({ state: "missing" });
    expect(readRows(scope, "/tasks/count")).toEqual({ state: "missing" });
  });
});
