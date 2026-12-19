import { listFixtures, readFixtureJson } from "@hn/testkit";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  CORE_ENTITY_TRAITS,
  classed,
  DATA_CLASS_KEY,
  DataClass,
  specs,
  TRAITS,
  TraitName,
} from "./index";

// Expected shape, written out from ADR-0008 and docs/architecture/06-data-model.md. Module-level code uses only
// these literals, so a missing export fails each test rather than the whole file.

const TRAIT_NAMES = [
  "timed",
  "actionable",
  "monetary",
  "located",
  "measurable",
  "authored",
  "participatory",
] as const;

const EXPECTED_CORE_ENTITY_TRAITS: Record<string, readonly string[]> = {
  person: [],
  place: ["located"],
  calendar_event: ["timed", "located", "participatory"],
  task: ["actionable"],
  goal: ["measurable"],
  document: ["authored", "participatory"],
  transaction: ["monetary", "timed"],
  trip: ["timed"],
  post: ["authored"],
  metric: ["measurable"],
  plan_block: ["timed"],
};

const ENVELOPE = ["id", "data_class", "trust", "provenance", "created_at", "updated_at"] as const;

/** Entity name (snake_case) to spec id (kebab-case). */
const entityId = (name: string): string => `entity-${name.replaceAll("_", "-")}`;

const TRAIT_IDS = TRAIT_NAMES.map((t) => `trait-${t}`);
const ENTITY_IDS = Object.keys(EXPECTED_CORE_ENTITY_TRAITS).map(entityId);
const DATA_MODEL_IDS = [...TRAIT_IDS, ...ENTITY_IDS, "log-event"];

/** Top-level properties classed local_only, per spec (docs/design/privacy.md classes; C-04). */
const LOCAL_ONLY_TOP_LEVEL: Record<string, readonly string[]> = {
  "trait-timed": [],
  "trait-actionable": [],
  "trait-monetary": ["account", "amount"],
  "trait-located": ["coordinates"],
  "trait-measurable": [],
  "trait-authored": [],
  "trait-participatory": [],
  "entity-person": ["handles"],
  "entity-place": ["coordinates"],
  "entity-calendar-event": ["coordinates"],
  "entity-task": [],
  "entity-goal": [],
  "entity-document": ["body_ref", "subject_stub"],
  "entity-transaction": ["account", "amount", "merchant"],
  "entity-trip": ["booking_reference"],
  "entity-post": [],
  "entity-metric": [],
  "entity-plan-block": [],
  "log-event": ["payload"],
};

// --- JSON Schema helpers ------------------------------------------------------------------------

type JsonObject = Record<string, unknown>;

const isObject = (v: unknown): v is JsonObject =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const escapePointer = (segment: string): string => segment.replace(/~/g, "~0").replace(/\//g, "~1");

function jsonSchema(schema: z.ZodType): JsonObject {
  return z.toJSONSchema(schema, { target: "draft-2020-12" }) as JsonObject;
}

function spec(id: string): z.ZodType {
  const schema = specs[id];
  if (!schema) throw new Error(`specs has no ${JSON.stringify(id)}`);
  return schema;
}

function propertiesOf(id: string): JsonObject {
  const props = jsonSchema(spec(id)).properties;
  if (!isObject(props)) throw new Error(`${id}: JSON Schema has no properties`);
  return props;
}

function requiredOf(id: string): string[] {
  const required = jsonSchema(spec(id)).required;
  return Array.isArray(required) ? (required as string[]) : [];
}

const SINGLE_SUBSCHEMA = ["items", "additionalProperties", "propertyNames", "contains", "not"];
const SUBSCHEMA_LISTS = ["prefixItems", "anyOf", "oneOf", "allOf"];
const SUBSCHEMA_MAPS = ["$defs", "patternProperties"];

/**
 * JSON pointers of every property schema (anywhere under `properties`, recursively) that lacks `key` or
 * whose value is not one of `classes`. Walks properties, items, additionalProperties when it is a schema,
 * prefixItems, combinators and $defs.
 */
function unclassedProperties(
  schema: unknown,
  key: string,
  classes: readonly string[],
  pointer = "",
): string[] {
  if (!isObject(schema)) return [];
  const out: string[] = [];
  if (isObject(schema.properties)) {
    for (const [name, sub] of Object.entries(schema.properties)) {
      const at = `${pointer}/properties/${escapePointer(name)}`;
      const cls = isObject(sub) ? sub[key] : undefined;
      if (typeof cls !== "string" || !classes.includes(cls)) out.push(at);
      out.push(...unclassedProperties(sub, key, classes, at));
    }
  }
  for (const k of SINGLE_SUBSCHEMA) {
    if (isObject(schema[k]))
      out.push(...unclassedProperties(schema[k], key, classes, `${pointer}/${k}`));
  }
  for (const k of SUBSCHEMA_LISTS) {
    const list = schema[k];
    if (Array.isArray(list)) {
      list.forEach((sub, i) => {
        out.push(...unclassedProperties(sub, key, classes, `${pointer}/${k}/${i}`));
      });
    }
  }
  for (const k of SUBSCHEMA_MAPS) {
    const map = schema[k];
    if (isObject(map)) {
      for (const [name, sub] of Object.entries(map)) {
        out.push(
          ...unclassedProperties(sub, key, classes, `${pointer}/${k}/${escapePointer(name)}`),
        );
      }
    }
  }
  return out;
}

// --- Fixtures -----------------------------------------------------------------------------------

interface FixtureCase {
  spec: string;
  file: string;
  doc: unknown;
}

/** Sibling of an invalid fixture naming the Zod 4 issue it must fail with (docs/guides/change-a-spec.md step 3). */
interface ExpectedIssue {
  code: string;
  path: (string | number)[];
}

const EXPECT_SUFFIX = ".expect.json";

const isCaseFile = (f: string): boolean => f.endsWith(".json") && !f.endsWith(EXPECT_SUFFIX);

const expectFileFor = (file: string): string => file.replace(/\.json$/, EXPECT_SUFFIX);

function loadCases(id: string, kind: "valid" | "invalid"): FixtureCase[] {
  return listFixtures(`${id}/v0/${kind}`)
    .filter(isCaseFile)
    .map((file) => ({ spec: id, file, doc: readFixtureJson(`${id}/v0/${kind}/${file}`) }));
}

function expectFiles(id: string, kind: "valid" | "invalid"): string[] {
  return listFixtures(`${id}/v0/${kind}`).filter((f) => f.endsWith(EXPECT_SUFFIX));
}

function expectedIssue(c: FixtureCase): ExpectedIssue {
  return readFixtureJson<ExpectedIssue>(`${c.spec}/v0/invalid/${expectFileFor(c.file)}`);
}

const validCases = DATA_MODEL_IDS.flatMap((id) => loadCases(id, "valid"));
const invalidCases = DATA_MODEL_IDS.flatMap((id) => loadCases(id, "invalid"));

function validDoc(id: string, file = "minimal.json"): JsonObject {
  const doc = readFixtureJson<unknown>(`${id}/v0/valid/${file}`);
  if (!isObject(doc)) throw new Error(`${id}/${file}: not an object`);
  return structuredClone(doc);
}

const parses = (id: string, value: unknown): boolean => spec(id).safeParse(value).success;

// --- Tests --------------------------------------------------------------------------------------

describe("data class on every field (C-04)", () => {
  it('DATA_CLASS_KEY is "x-hn-data-class"', () => {
    expect(DATA_CLASS_KEY).toBe("x-hn-data-class");
  });

  it("classed() emits the data class into JSON Schema", () => {
    const s = jsonSchema(classed(z.string(), "local_only"));
    expect(s[DATA_CLASS_KEY]).toBe("local_only");
  });

  it("the walker reports a field without a data class, by JSON pointer", () => {
    const probe = z
      .object({
        ok: classed(z.string(), "shareable"),
        bare: z.string(),
        nested: classed(
          z.object({ inner: z.number(), fine: classed(z.number(), "pseudonymizable") }),
          "pseudonymizable",
        ),
        list: classed(z.array(z.object({ deep: z.boolean() })), "shareable"),
      })
      .strict();
    expect(unclassedProperties(jsonSchema(probe), DATA_CLASS_KEY, DataClass.options)).toEqual([
      "/properties/bare",
      "/properties/nested/properties/inner",
      "/properties/list/items/properties/deep",
    ]);
  });

  it("the walker rejects a data class value outside DataClass", () => {
    const probe = z.object({
      good: classed(z.string(), "local_only"),
      odd: z.string().meta({ [DATA_CLASS_KEY]: "public" }),
    });
    expect(unclassedProperties(jsonSchema(probe), DATA_CLASS_KEY, DataClass.options)).toEqual([
      "/properties/odd",
    ]);
  });

  it("C-04 every spec field declares a data class", () => {
    expect(Object.keys(specs)).toEqual(expect.arrayContaining(DATA_MODEL_IDS));
    const offenders = Object.entries(specs).flatMap(([id, schema]) =>
      unclassedProperties(jsonSchema(schema), DATA_CLASS_KEY, DataClass.options).map(
        (p) => `${id}#${p}`,
      ),
    );
    expect(offenders).toEqual([]);
  });

  it.each(DATA_MODEL_IDS)("%s classes exactly the expected top-level fields local_only", (id) => {
    const props = propertiesOf(id);
    const local = Object.entries(props)
      .filter(([, s]) => isObject(s) && s[DATA_CLASS_KEY] === "local_only")
      .map(([k]) => k)
      .sort();
    expect(local).toEqual(LOCAL_ONLY_TOP_LEVEL[id]);
  });

  it("nested local_only fields: provenance.item_ref, coordinates.lat/lon, handles[].value", () => {
    const cls = (s: unknown): unknown => (isObject(s) ? s[DATA_CLASS_KEY] : undefined);
    const at = (s: unknown, ...path: string[]): unknown =>
      path.reduce<unknown>((cur, k) => (isObject(cur) ? cur[k] : undefined), s);
    const person = propertiesOf("entity-person");
    const located = propertiesOf("trait-located");
    const log = propertiesOf("log-event");
    expect(cls(at(person.provenance, "properties", "item_ref"))).toBe("local_only");
    expect(cls(at(log.provenance, "properties", "item_ref"))).toBe("local_only");
    expect(cls(at(located.coordinates, "properties", "lat"))).toBe("local_only");
    expect(cls(at(located.coordinates, "properties", "lon"))).toBe("local_only");
    expect(cls(at(person.handles, "items", "properties", "value"))).toBe("local_only");
  });
});

describe("data-model fixtures (specs/fixtures/<id>/v0)", () => {
  it.each(DATA_MODEL_IDS)("%s is registered with at least 1 valid and 2 invalid fixtures", (id) => {
    expect(specs[id], id).toBeDefined();
    expect(validCases.filter((c) => c.spec === id).length).toBeGreaterThanOrEqual(1);
    expect(invalidCases.filter((c) => c.spec === id).length).toBeGreaterThanOrEqual(2);
  });

  it.each(validCases.map((c) => [`${c.spec}/valid/${c.file}`, c] as const))(
    "accepts %s",
    (_name, c) => {
      const result = spec(c.spec).safeParse(c.doc);
      expect(result.error?.issues ?? []).toEqual([]);
      expect(result.success).toBe(true);
    },
  );

  it.each(invalidCases.map((c) => [`${c.spec}/invalid/${c.file}`, c] as const))(
    "rejects %s with the issue named in its .expect.json",
    (_name, c) => {
      const want = expectedIssue(c);
      expect(Object.keys(want).sort()).toEqual(["code", "path"]);
      const result = spec(c.spec).safeParse(c.doc);
      expect(result.success).toBe(false);
      const got = (result.error?.issues ?? []).map((i) => ({ code: i.code, path: [...i.path] }));
      expect(got).toContainEqual({ code: want.code, path: want.path });
    },
  );

  it.each(DATA_MODEL_IDS)(
    "%s: every invalid case has an .expect.json and none is orphaned",
    (id) => {
      const cases = listFixtures(`${id}/v0/invalid`).filter(isCaseFile);
      const expects = expectFiles(id, "invalid");
      expect(expects.sort()).toEqual(cases.map(expectFileFor).sort());
      expect(expectFiles(id, "valid")).toEqual([]);
    },
  );

  it.each(["entity-transaction", "entity-document"])(
    "%s rows are local_only: every valid fixture says so and pseudonymizable is rejected",
    (id) => {
      for (const c of validCases.filter((v) => v.spec === id)) {
        expect({ file: c.file, data_class: (c.doc as JsonObject).data_class }).toEqual({
          file: c.file,
          data_class: "local_only",
        });
      }
      expect(parses(id, { ...validDoc(id), data_class: "pseudonymizable" })).toBe(false);
      expect(parses(id, { ...validDoc(id), data_class: "shareable" })).toBe(false);
    },
  );
});

describe("traits (ADR-0008)", () => {
  it("TraitName lists the seven traits in ADR order", () => {
    expect(TraitName.options).toEqual([...TRAIT_NAMES]);
  });

  it("TRAITS has one schema per TraitName, the same as its registered spec", () => {
    expect(Object.keys(TRAITS)).toEqual([...TRAIT_NAMES]);
    for (const name of TRAIT_NAMES) {
      expect(jsonSchema(TRAITS[name])).toEqual(jsonSchema(spec(`trait-${name}`)));
    }
  });

  it("CORE_ENTITY_TRAITS matches the data model table", () => {
    expect(CORE_ENTITY_TRAITS).toEqual(EXPECTED_CORE_ENTITY_TRAITS);
  });

  it.each(Object.keys(EXPECTED_CORE_ENTITY_TRAITS))(
    "entity %s carries each listed trait's fields with identical schemas",
    (name) => {
      const id = entityId(name);
      const props = propertiesOf(id);
      const required = requiredOf(id);
      const traits = (CORE_ENTITY_TRAITS as Record<string, readonly string[]>)[name] ?? [];
      expect(traits).toEqual(EXPECTED_CORE_ENTITY_TRAITS[name]);
      for (const trait of traits) {
        const traitId = `trait-${trait}`;
        for (const [field, sub] of Object.entries(propertiesOf(traitId))) {
          expect({ [field]: props[field] }).toEqual({ [field]: sub });
        }
        for (const field of requiredOf(traitId)) {
          expect(required).toContain(field);
        }
      }
    },
  );

  it.each(Object.keys(EXPECTED_CORE_ENTITY_TRAITS))(
    "entity %s starts with the six envelope fields",
    (name) => {
      const id = entityId(name);
      expect(Object.keys(propertiesOf(id)).slice(0, ENVELOPE.length)).toEqual([...ENVELOPE]);
      expect(requiredOf(id)).toEqual(expect.arrayContaining([...ENVELOPE]));
    },
  );
});

describe("specs registry: data model", () => {
  it("registers all 19 data-model ids, kebab-case", () => {
    expect(DATA_MODEL_IDS).toHaveLength(19);
    for (const id of DATA_MODEL_IDS) {
      expect(id).toMatch(/^[a-z][a-z0-9-]*$/);
      expect(specs[id], id).toBeDefined();
    }
  });

  it("entity-* ids match CORE_ENTITY_TRAITS keys", () => {
    const registered = Object.keys(specs)
      .filter((id) => id.startsWith("entity-"))
      .sort();
    expect(registered).toEqual(Object.keys(CORE_ENTITY_TRAITS).map(entityId).sort());
  });

  it("trait-* ids match TraitName", () => {
    const registered = Object.keys(specs)
      .filter((id) => id.startsWith("trait-"))
      .sort();
    expect(registered).toEqual(TraitName.options.map((t: string) => `trait-${t}`).sort());
  });
});

describe("primitives, through the specs that use them", () => {
  it.each(["8", "9", "Z"])(
    "Ulid rejects a first character of %j (above 7 overflows 128 bits)",
    (first) => {
      const doc = validDoc("log-event");
      expect(parses("log-event", doc)).toBe(true);
      expect(parses("log-event", { ...doc, id: `${first}${String(doc.id).slice(1)}` })).toBe(false);
      expect(parses("log-event", { ...doc, id: `7${String(doc.id).slice(1)}` })).toBe(true);
    },
  );

  it("Ulid rejects lowercase and 25 characters", () => {
    const doc = validDoc("entity-metric");
    expect(parses("entity-metric", doc)).toBe(true);
    const id = String(doc.id);
    expect(parses("entity-metric", { ...doc, id: id.toLowerCase() })).toBe(false);
    expect(parses("entity-metric", { ...doc, id: id.slice(0, 25) })).toBe(false);
    expect(parses("entity-metric", { ...doc, id: `${id}0` })).toBe(false);
    expect(parses("entity-metric", { ...doc, id: `${id.slice(0, 25)}U` })).toBe(false);
  });

  it.each(["2026-03-02T09:00:00", "2026-03-02", "not a date", 1772442000000])(
    "Timestamp rejects %j",
    (value) => {
      const doc = validDoc("entity-metric");
      expect(parses("entity-metric", doc)).toBe(true);
      expect(parses("entity-metric", { ...doc, created_at: value })).toBe(false);
    },
  );

  it.each(["2026-03-02T09:00:00Z", "2026-03-02T09:00:00.123+05:30", "2026-03-02T09:00:00-08:00"])(
    "Timestamp accepts %j",
    (value) => {
      expect(parses("entity-metric", { ...validDoc("entity-metric"), created_at: value })).toBe(
        true,
      );
    },
  );

  it.each(["1e3", "1.", ".5", "+1", "1,000", "", 1000, 12.5])(
    "monetary amount rejects %j",
    (amount) => {
      const doc = validDoc("trait-monetary");
      expect(parses("trait-monetary", doc)).toBe(true);
      expect(parses("trait-monetary", { ...doc, amount })).toBe(false);
    },
  );

  it.each(["0", "-0.01", "123456789012.3456"])("monetary amount accepts %j", (amount) => {
    expect(parses("trait-monetary", { ...validDoc("trait-monetary"), amount })).toBe(true);
  });

  it.each(DATA_MODEL_IDS)("%s is strict: an unknown key is rejected", (id) => {
    const first = listFixtures(`${id}/v0/valid`)[0];
    if (!first) throw new Error(`${id}: no valid fixture`);
    const doc = validDoc(id, first);
    expect(parses(id, doc)).toBe(true);
    expect(parses(id, { ...doc, zz_unknown: true })).toBe(false);
    expect(jsonSchema(spec(id)).additionalProperties).toBe(false);
  });
});
