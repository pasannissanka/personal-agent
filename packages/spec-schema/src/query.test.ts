import { listFixtures, readFixtureJson } from "@hn/testkit";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { CORE_ENTITIES, DATA_CLASS_KEY, QUERY_FIELDS, Query, QueryToolArgs, specs } from "./index";

const task = (rest: object) => ({ type: "task", totals: { n: { op: "count" } }, ...rest });
const ok = (body: unknown) => Query.safeParse(body).success;
const files = (kind: string) =>
  listFixtures(`query/v0/${kind}`).filter((f) => !f.endsWith(".expect.json"));

describe("query", () => {
  it.each(files("valid"))("accepts %s", (file) => {
    expect(Query.safeParse(readFixtureJson(`query/v0/valid/${file}`)).error).toBeUndefined();
  });

  it.each(files("invalid"))("refuses %s", (file) => {
    const { code, path } = readFixtureJson<{ code: string; path: unknown[] }>(
      `query/v0/invalid/${file.replace(/\.json$/, ".expect.json")}`,
    );
    const { error } = Query.safeParse(readFixtureJson(`query/v0/invalid/${file}`));
    expect(error?.issues).toContainEqual(expect.objectContaining({ code, path }));
  });

  it("is a published spec, and names its rule for other validators", () => {
    expect(specs.query).toBe(Query);
    expect(z.toJSONSchema(Query)).toMatchObject({ "x-hn-refine": ["query-gives"] });
  });

  it("takes {today} for every field that is a time, and for no other", () => {
    for (const [type, fields] of QUERY_FIELDS) {
      for (const [field, kind] of fields) {
        const op = kind === "list" ? "contains" : "eq";
        const body = { type, where: [{ field, op, value: { today: 0 } }], totals: {} };
        const got = ok({ ...body, totals: { n: { op: "count" } } });
        expect({ type, field, got }).toEqual({ type, field, got: kind === "time" });
      }
    }
  });

  it("C-15 the tool `query` takes no {today}: only a registered query moves with the day", () => {
    const where = [{ field: "due", op: "lt", value: { today: 0 } }];
    expect(ok(task({ where }))).toBe(true);
    expect(QueryToolArgs.safeParse({ type: "task", where }).success).toBe(false);
  });

  it("C-15 no name of a field, a total or a condition can carry code", () => {
    for (const name of ["title; DROP TABLE entity", "constructor", "__proto__", "data.title", ""]) {
      const where = [{ field: name, op: "eq", value: "x" }];
      expect(ok(task({ where }))).toBe(false);
      expect(ok(task({ rows: { fields: [name], limit: 1 } }))).toBe(false);
      expect(ok(task({ totals: { n: { op: "sum", field: name } } }))).toBe(false);
    }
    expect(ok(task({ totals: { "count(*)": { op: "count" } } }))).toBe(false);
  });

  it("knows only fields that the records have, and none of the host's own marks", () => {
    expect([...QUERY_FIELDS.keys()]).toEqual(Object.keys(CORE_ENTITIES));
    for (const [type, fields] of QUERY_FIELDS) {
      const { shape } = CORE_ENTITIES[type as keyof typeof CORE_ENTITIES];
      for (const name of fields.keys()) expect(Object.keys(shape)).toContain(name);
      for (const mark of ["data_class", "trust", "provenance"]) {
        expect(fields.has(mark)).toBe(false);
      }
    }
  });

  it("C-04 what a condition compares with is local_only", () => {
    const { where } = z.toJSONSchema(Query).properties as Record<string, Record<string, unknown>>;
    const items = where?.items as { properties: { value: Record<string, unknown> } };
    expect(where?.[DATA_CLASS_KEY]).toBe("local_only");
    expect(items.properties.value[DATA_CLASS_KEY]).toBe("local_only");
  });
});
