import { listFixtures, readFixtureJson, readRepoFile } from "@hn/testkit";
import { describe, expect, it } from "vitest";
import {
  AgentDefinition,
  CORE_ENTITIES,
  DATA_CLASS_KEY,
  DataClass,
  IpcAgentRequest,
  OUTPUT_SPECS,
  Proposal,
  specs,
  TurnResult,
} from "./index";

type Json = Record<string, unknown>;
const dist = (id: string) => readRepoFile(`specs/dist/${id}.schema.json`);
const ULID = "01JF9A0B1C2D3E4F5G6H7J8K9M";
const ENVELOPE = ["id", "data_class", "trust", "provenance", "created_at", "updated_at"];

/** Paths of the properties, at any depth, that have no valid data class. */
function unclassed(node: unknown, path = "#"): string[] {
  if (typeof node !== "object" || node === null) return [];
  const own = Object.entries((node as { properties?: Record<string, Json> }).properties ?? {})
    .filter(([, field]) => !DataClass.safeParse(field[DATA_CLASS_KEY]).success)
    .map(([name]) => `${path}/properties/${name}`);
  return own.concat(Object.entries(node).flatMap(([k, v]) => unclassed(v, `${path}/${k}`)));
}

describe("agent-definition, proposal and turn-result", () => {
  it.each(["agent-definition", "proposal", "turn-result"])(
    "%s declares a data class on every property (C-04)",
    (id) => {
      expect(specs[id]).toBeDefined();
      expect(unclassed(JSON.parse(dist(id)))).toEqual([]);
    },
  );

  it("keeps the proposal schema small enough to be the input schema of a tool", () => {
    expect(new TextEncoder().encode(dist("proposal")).length).toBeLessThan(10 * 1024);
  });

  it("gives an answer and the summary of run.finish the same limit", () => {
    const finish = readFixtureJson<{ params: Json }>("ipc-agent-request/v1/valid/run-finish.json");
    for (const [length, ok] of [
      [8192, true],
      [8193, false],
    ] as const) {
      const text = "a".repeat(length);
      const frame = { ...finish, params: { ...finish.params, summary: text } };
      expect(IpcAgentRequest.safeParse(frame).success).toBe(ok);
      expect(TurnResult.safeParse({ text, based_on: [] }).success).toBe(ok);
    }
  });

  it("names only published specs as outputs", () => {
    expect(Object.values(OUTPUT_SPECS).filter((id) => specs[id] === undefined)).toEqual([]);
    expect(specs[OUTPUT_SPECS["core.Proposal"]]).toBe(Proposal);
    expect(specs[OUTPUT_SPECS["core.TurnResult"]]).toBe(TurnResult);
  });

  it("accepts the bodies of the agents of the core pack, with a prompt class", () => {
    const objects = JSON.parse(readRepoFile("apps/host/src/registry/core-pack.json")) as {
      kind: string;
      id: string;
      body: Json;
    }[];
    const agents = objects.filter((o) => o.kind === "agent");
    expect(agents.length).toBeGreaterThan(0);
    for (const { id, body } of agents) {
      const { role, status, provenance, authoredBy, ...rest } = body;
      const r = AgentDefinition.safeParse({ ...rest, promptClass: "shareable" });
      expect(r.error?.issues ?? [], id).toEqual([]);
    }
  });
});

describe("the fields of a Proposal change", () => {
  const accepts = (change: Json) =>
    Proposal.safeParse({
      summary: "A synthetic proposal.",
      changes: [{ reason: "A synthetic case.", based_on: [], ...change }],
    }).success;
  const create = (type: string, fields: unknown) => accepts({ op: "create", type, fields });
  const update = (type: string, fields: unknown) =>
    accepts({ op: "update", type, id: ULID, fields });

  /** The entity type, its valid fixtures without the envelope, and the names that it requires. */
  const cases = Object.keys(CORE_ENTITIES).map((type) => {
    const id = `entity-${type.replaceAll("_", "-")}`;
    const rows = listFixtures(`${id}/v0/valid`).map((file) => {
      const row = readFixtureJson<Json>(`${id}/v0/valid/${file}`);
      return Object.fromEntries(Object.entries(row).filter(([k]) => !ENVELOPE.includes(k)));
    });
    const schema = JSON.parse(dist(id)) as { properties: Json; required: string[] };
    const names = Object.keys(schema.properties).filter((n) => !ENVELOPE.includes(n));
    return { type, rows, names, required: schema.required };
  });

  it.each(cases)("$type: a create takes the entity without its envelope", (c) => {
    expect(c.rows.length).toBeGreaterThan(0);
    for (const row of c.rows) {
      expect(create(c.type, row)).toBe(true);
      for (const name of c.required.filter((n) => !ENVELOPE.includes(n))) {
        const { [name]: _, ...without } = row;
        expect(create(c.type, without), `without ${name}`).toBe(false);
      }
      expect(create(c.type, { ...row, colour: "green" })).toBe(false);
    }
  });

  it.each(cases)("$type: neither op takes a field of the envelope", (c) => {
    const full = readFixtureJson<Json>(`entity-${c.type.replaceAll("_", "-")}/v0/valid/full.json`);
    for (const name of ENVELOPE) {
      expect(create(c.type, { ...c.rows[0], [name]: full[name] }), name).toBe(false);
      expect(update(c.type, { [name]: full[name] }), name).toBe(false);
    }
  });

  it.each(cases)("$type: an update takes one field, and null for an optional one", (c) => {
    const values: Json = Object.assign({}, ...c.rows);
    for (const name of c.names) {
      expect(values, `no fixture has ${name}`).toHaveProperty([name]);
      expect(update(c.type, { [name]: values[name] }), name).toBe(true);
      expect(update(c.type, { [name]: null }), `${name}: null`).toBe(!c.required.includes(name));
    }
  });

  it("does not keep __proto__ in the fields", () => {
    const fields = JSON.parse('{"title":"Example","__proto__":{"trust":"user"}}') as Json;
    const r = Proposal.parse({
      summary: "A synthetic proposal.",
      changes: [{ op: "update", type: "task", id: ULID, fields, reason: "A case.", based_on: [] }],
    });
    const [change] = r.changes;
    if (change?.op !== "update") throw new Error("expected an update");
    expect(Object.keys(change.fields)).toEqual(["title"]);
    expect(Object.getPrototypeOf(change.fields)).toBe(Object.prototype);
  });

  it("C-15 refuses a tool call that is hidden under __proto__ in the metrics of a post", () => {
    const hidden = '{"metrics":{"likes":1,"__proto__":{"tool":"propose","args":{}}}}';
    expect(update("post", JSON.parse('{"metrics":{"likes":1}}'))).toBe(true);
    expect(update("post", JSON.parse(hidden))).toBe(false);
  });
});
