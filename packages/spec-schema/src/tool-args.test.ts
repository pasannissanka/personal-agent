import { listFixtures, readFixtureJson, readRepoFile } from "@hn/testkit";
import { describe, expect, it } from "vitest";
import {
  AskUserToolArgs,
  CORE_ENTITIES,
  DATA_CLASS_KEY,
  DataClass,
  GetEntityToolArgs,
  Proposal,
  ProposeToolArgs,
  QueryToolArgs,
  SolveToolArgs,
  specs,
} from "./index";

type Json = Record<string, unknown>;
const IDS = ["query", "get-entity", "propose", "ask-user", "solve"].map((n) => `tool-args-${n}`);
const ALL_IDS = [...IDS, "tool-args-memory", "tool-args-run-subagent"];
const dist = (id: string) => JSON.parse(readRepoFile(`specs/dist/${id}.schema.json`)) as Json;
const ULID = "01JF9A0B1C2D3E4F5G6H7J8K9M";
const OTHER = "01JF9A0B1C2D3E4F5G6H7J8K9N";
const ENVELOPE = ["id", "data_class", "trust", "provenance", "created_at", "updated_at"];

type Kind = "text" | "enum" | "boolean" | "number" | "time" | "decimal" | "ref" | "id" | "list";

/** Written by hand on purpose: a new or changed entity field has to be decided here (C-04). */
const EVERY: Record<string, Kind> = { id: "id", created_at: "time", updated_at: "time" };
const TABLE: Record<keyof typeof CORE_ENTITIES, Record<string, Kind>> = {
  person: { kind: "enum", names: "list", role: "text", importance: "number" },
  place: { label: "text", kind: "enum", place_ref: "ref" },
  calendar_event: {
    kind: "enum",
    title: "text",
    fixed: "boolean",
    roster_version: "text",
    start: "time",
    end: "time",
    recurrence: "text",
    place_ref: "ref",
  },
  task: {
    kind: "enum",
    title: "text",
    priority: "number",
    origin: "text",
    pack: "text",
    status: "enum",
    due: "time",
    effort_minutes: "number",
  },
  goal: {
    kind: "text",
    target: "text",
    cadence: "text",
    horizon: "time",
    value: "number",
    unit: "text",
    measured_at: "time",
  },
  document: {
    kind: "enum",
    subject_stub: "text",
    body_ref: "text",
    author_ref: "ref",
    authored_at: "time",
  },
  transaction: {
    kind: "enum",
    merchant: "text",
    category: "text",
    period: "text",
    amount: "decimal",
    currency: "text",
    account: "text",
    start: "time",
    end: "time",
    recurrence: "text",
  },
  trip: {
    kind: "enum",
    booking_reference: "text",
    start: "time",
    end: "time",
    recurrence: "text",
  },
  post: {
    kind: "enum",
    channel: "text",
    draft: "text",
    scheduled_at: "time",
    author_ref: "ref",
    authored_at: "time",
  },
  metric: { kind: "text", value: "number", unit: "text", measured_at: "time" },
  plan_block: {
    block_type: "text",
    ref: "ref",
    locked: "boolean",
    reason_codes: "list",
    start: "time",
    end: "time",
    recurrence: "text",
  },
};

const OPS = ["eq", "ne", "lt", "lte", "gt", "gte", "contains"];
const ORDERED = ["eq", "ne", "lt", "lte", "gt", "gte"];
const ALLOWED: Record<Kind, string[]> = {
  text: ["eq", "ne", "contains"],
  enum: ["eq", "ne"],
  boolean: ["eq", "ne"],
  number: ORDERED,
  time: ORDERED,
  decimal: ORDERED,
  ref: ["eq", "ne"],
  id: ["eq", "ne"],
  list: ["contains"],
};

const schemaOf = (type: string) =>
  dist(`entity-${type.replaceAll("_", "-")}`).properties as Record<string, { enum?: string[] }>;

function sample(type: string, field: string, kind: Kind): unknown {
  if (kind === "enum") return schemaOf(type)[field]?.enum?.[0];
  if (kind === "boolean") return true;
  if (kind === "number") return 2;
  if (kind === "time") return "2026-03-02T09:00:00+01:00";
  if (kind === "decimal") return "-12.50";
  if (kind === "ref" || kind === "id") return ULID;
  return "report";
}

const paths = (r: { error?: { issues: { path: PropertyKey[] }[] } | undefined }) =>
  r.error?.issues.map((i) => i.path) ?? [];

const fieldsOfType = (type: keyof typeof CORE_ENTITIES) => ({ ...EVERY, ...TABLE[type] });
const types = Object.keys(CORE_ENTITIES) as (keyof typeof CORE_ENTITIES)[];

describe("core tool argument specs", () => {
  it.each(IDS)("%s is published with fixtures", (id) => {
    expect(specs[id]).toBeDefined();
    for (const kind of ["valid", "invalid"]) {
      expect(listFixtures(`${id}/v0/${kind}`).length).toBeGreaterThan(0);
    }
  });

  it.each(ALL_IDS)("%s is one object with a root description under 1024 characters", (id) => {
    const schema = dist(id);
    expect(schema.type).toBe("object");
    for (const union of ["oneOf", "anyOf", "allOf"]) expect(schema).not.toHaveProperty(union);
    expect(schema.additionalProperties).toBe(false);
    expect((schema.description as string).length).toBeGreaterThan(0);
    expect((schema.description as string).length).toBeLessThan(1024);
  });

  it.each(IDS)("%s declares a data class on every property (C-04)", (id) => {
    const unclassed = (node: unknown, path = "#"): string[] => {
      if (typeof node !== "object" || node === null) return [];
      const own = Object.entries((node as { properties?: Record<string, Json> }).properties ?? {})
        .filter(([, field]) => !DataClass.safeParse(field[DATA_CLASS_KEY]).success)
        .map(([name]) => `${path}/properties/${name}`);
      return own.concat(Object.entries(node).flatMap(([k, v]) => unclassed(v, `${path}/${k}`)));
    };
    expect(unclassed(dist(id))).toEqual([]);
  });

  it("exports the schemas that are registered", () => {
    expect(IDS.map((id) => specs[id])).toEqual([
      QueryToolArgs,
      GetEntityToolArgs,
      ProposeToolArgs,
      AskUserToolArgs,
      SolveToolArgs,
    ]);
  });
});

describe("tool-args-query", () => {
  const where = (type: string, field: string, op: string, value: unknown) =>
    QueryToolArgs.safeParse({ type, where: [{ field, op, value }] });

  it.each(types)("%s: the table names real fields", (type) => {
    const names = Object.keys(schemaOf(type));
    for (const name of Object.keys(fieldsOfType(type))) expect(names).toContain(name);
  });

  it.each(types)("%s: each field takes exactly the ops of its kind", (type) => {
    for (const [field, kind] of Object.entries(fieldsOfType(type))) {
      for (const op of OPS) {
        const r = where(type, field, op, sample(type, field, kind));
        if (ALLOWED[kind].includes(op)) expect(r.success, `${field} ${op}`).toBe(true);
        else expect(paths(r), `${field} ${op}`).toEqual([["where", 0, "op"]]);
      }
    }
  });

  it.each(types)("C-15 %s: no other field can be compared or ordered", (type) => {
    const others = [...Object.keys(schemaOf(type)), "constructor", "__proto__", "toString"].filter(
      (name) => !Object.hasOwn(fieldsOfType(type), name),
    );
    expect(others).toEqual(expect.arrayContaining(["trust", "data_class", "provenance"]));
    for (const field of others) {
      for (const op of OPS) {
        expect(paths(where(type, field, op, "report")), `${field} ${op}`).toEqual([
          ["where", 0, "field"],
        ]);
      }
      const r = QueryToolArgs.safeParse({ type, order_by: { field } });
      expect(paths(r), field).toEqual([["order_by", "field"]]);
    }
  });

  it.each(types)("%s: a value of the wrong kind is refused", (type) => {
    const wrong: Record<Kind, unknown[]> = {
      text: [1, true],
      enum: ["no_such_member", 1, true],
      boolean: ["true", 1],
      number: ["2", true],
      time: ["2026-03-02", "tomorrow", 1],
      decimal: [12.5, "12,50", "a lot", true],
      ref: ["report", 1],
      id: ["report", 1],
      list: [1, true],
    };
    for (const [field, kind] of Object.entries(fieldsOfType(type))) {
      for (const value of wrong[kind]) {
        const r = where(type, field, ALLOWED[kind][0] as string, value);
        expect(paths(r), `${field} ${String(value)}`).toEqual([["where", 0, "value"]]);
      }
    }
  });

  it.each(types)("%s: orders by every comparable field but refs and lists", (type) => {
    for (const [field, kind] of Object.entries(fieldsOfType(type))) {
      const r = QueryToolArgs.safeParse({ type, order_by: { field, descending: true } });
      expect(r.success, field).toBe(kind !== "ref" && kind !== "list");
    }
  });

  it("lists the fields and kinds of each type for the model", () => {
    const { properties } = dist("tool-args-query") as { properties: Record<string, Json> };
    const lines = String(properties.where?.description).split("\n");
    for (const type of types) {
      const line = lines.find((l) => l.startsWith(`${type}: `)) ?? "";
      const named = line.slice(type.length + 2).replace(/ \([^)]*\)/g, "");
      expect(named.split(", ").map((f) => f.split(" ")[0])).toEqual(
        expect.arrayContaining(Object.keys(TABLE[type])),
      );
      expect(named.split(", ").length).toBe(Object.keys(TABLE[type]).length);
    }
  });
});

describe("the fields that propose lists", () => {
  const changes = (dist("tool-args-propose").properties as Record<string, Json>).changes as {
    items: { oneOf: { properties: Record<string, { description?: string }> }[] };
  };
  const [create, update, remove] = changes.items.oneOf;
  const text = create?.properties.fields?.description ?? "";

  it("describes every property of every change", () => {
    for (const variant of [create, update, remove]) {
      for (const [name, field] of Object.entries(variant?.properties ?? {})) {
        expect(field.description, name).toBeTruthy();
      }
    }
  });

  it.each(types)("%s: every field, with * on the needed ones", (type) => {
    const schema = dist(`entity-${type.replaceAll("_", "-")}`);
    const line = text.split("\n").find((l) => l.startsWith(`${type}: `)) ?? "";
    for (const name of Object.keys(schema.properties as Json)) {
      if (ENVELOPE.includes(name)) continue;
      const needed = (schema.required as string[]).includes(name);
      expect(line, name).toMatch(new RegExp(`(: |, )${name}${needed ? "\\*" : ""} `));
    }
    for (const name of ENVELOPE) expect(line).not.toMatch(new RegExp(`(: |, )${name}\\*? `));
  });

  it("writes the kinds of fields in short form", () => {
    expect(text).toContain("\ntask: kind* (task|commitment), title* text, priority 0-3, ");
    expect(text).toContain("due time");
    expect(text).toContain("amount* decimal text, currency* 3-letter code");
    expect(text).toContain("participants* [{person_ref* ref, role text}]");
    expect(text).toContain("coordinates {lat* -90 to 90, lon* -180 to 180}");
    expect(text).toContain("metrics {name: number}");
  });

  it("is the schema of proposal apart from $id and description", () => {
    const { $id: _, description: a, ...propose } = dist("tool-args-propose");
    const { $id: __, description: b, ...proposal } = dist("proposal");
    expect(propose).toEqual(proposal);
    expect(a).not.toBe(b);
  });

  it("refuses what Proposal refuses", () => {
    const bad = {
      summary: "A synthetic proposal.",
      changes: [{ op: "delete", type: "task", id: ULID, reason: "A case.", based_on: [] }],
    };
    bad.changes.push({ ...(bad.changes[0] as (typeof bad.changes)[number]) });
    expect(paths(ProposeToolArgs.safeParse(bad))).toEqual(paths(Proposal.safeParse(bad)));
    expect(ProposeToolArgs.safeParse(bad).success).toBe(false);
  });
});

describe("tool-args-solve", () => {
  const base = readFixtureJson<Json>("tool-args-solve/v0/valid/smallest.json");
  const solve = (more: Json) => SolveToolArgs.safeParse({ ...base, ...more });
  const window = (start: string, end: string) => solve({ start, end });

  it("takes a window of at most 31 days", () => {
    expect(window("2026-03-01T00:00:00Z", "2026-04-01T00:00:00Z").success).toBe(true);
    expect(paths(window("2026-03-01T00:00:00Z", "2026-04-01T00:00:01Z"))).toEqual([["end"]]);
  });

  it("compares instants, not text", () => {
    expect(window("2026-03-02T09:00:00+02:00", "2026-03-02T08:00:00Z").success).toBe(true);
    expect(paths(window("2026-03-02T09:00:00Z", "2026-03-02T10:00:00+01:00"))).toEqual([["end"]]);
  });

  it("wants each between span to overlap the window", () => {
    const at = (start: string, end: string) =>
      solve({
        start: "2026-03-02T08:00:00Z",
        end: "2026-03-02T18:00:00Z",
        tasks: [{ id: ULID, between: [{ start, end }] }],
      });
    expect(at("2026-03-02T07:00:00Z", "2026-03-02T09:00:00Z").success).toBe(true);
    for (const [start, end] of [
      ["2026-03-02T06:00:00Z", "2026-03-02T08:00:00Z"],
      ["2026-03-02T18:00:00Z", "2026-03-02T19:00:00Z"],
      ["2026-03-02T10:00:00Z", "2026-03-02T10:00:00Z"],
    ] as const) {
      expect(paths(at(start, end))).toEqual([["tasks", 0, "between", 0]]);
    }
  });

  it("takes an id once in tasks and fixed together", () => {
    expect(paths(solve({ tasks: [{ id: ULID }, { id: ULID }] }))).toEqual([["tasks", 1, "id"]]);
    expect(paths(solve({ tasks: [{ id: ULID }], fixed: [OTHER, ULID] }))).toEqual([["fixed", 1]]);
  });
});
