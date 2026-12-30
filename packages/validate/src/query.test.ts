import { CORE_ENTITIES, QUERY_FIELDS, type Query } from "@hn/spec-schema";
import { makeEntity, readFixtureJson } from "@hn/testkit";
import { describe, expect, it } from "vitest";
import { type ResultShape, resultShape, validate } from "./index";

const query = (name: string) => readFixtureJson<Query>(`query/v0/valid/${name}.json`);

describe("resultShape", () => {
  it("gives rows with the named fields, and each total beside them", () => {
    const row = { id: "value", title: "value", due: "value", effort_minutes: "value" };
    expect(resultShape(query("open-tasks"))).toEqual({
      fields: { rows: { rows: { fields: row } }, count: "value", minutes: "value" },
    });
  });

  it("gives no rows when the query names none", () => {
    expect(resultShape(query("overdue-count"))).toEqual({ fields: { count: "value" } });
  });

  it("leads into a ref, and into a list by its place", () => {
    expect(resultShape(query("plan-blocks-today"))).toMatchObject({
      fields: {
        rows: {
          rows: {
            fields: {
              ref: { fields: { type: "value", id: "value" } },
              reason_codes: { rows: "value" },
            },
          },
        },
      },
    });
  });

  it("fits what the records of every type really hold", () => {
    const fits = (shape: ResultShape | undefined, value: unknown): boolean => {
      if (shape === undefined) return false;
      if (shape === "value") return typeof value !== "object";
      if ("rows" in shape) return Array.isArray(value) && value.every((v) => fits(shape.rows, v));
      return Object.entries(value as object).every(([key, v]) => fits(shape.fields[key], v));
    };
    for (const type of Object.keys(CORE_ENTITIES) as (keyof typeof CORE_ENTITIES)[]) {
      const fields = [...(QUERY_FIELDS.get(type)?.keys() ?? [])];
      const body = { type, rows: { fields, limit: 1 } };
      expect(validate("query", body).ok).toBe(true);
      const record = makeEntity(type) as Record<string, unknown>;
      const row = Object.fromEntries(
        fields.filter((name) => name in record).map((name) => [name, record[name]]),
      );
      expect({ type, fits: fits(resultShape(body), { rows: [row] }) }).toEqual({
        type,
        fits: true,
      });
    }
  });
});
