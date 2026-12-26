import {
  CoreToolName,
  DATA_CLASS_KEY,
  TOOL_NAME_CHARSET as SPEC_SCHEMA_TOOL_NAME_CHARSET,
  TOOL_NAME_GRAMMAR as SPEC_SCHEMA_TOOL_NAME_GRAMMAR,
  specs,
} from "@hn/spec-schema";
import { readFixtureJson, readRepoFile } from "@hn/testkit";
import { describe, expect, it } from "vitest";
import {
  PACKAGE_NAME,
  parseToolName,
  SPEC_IDS,
  TOOL_NAME_CHARSET,
  TOOL_NAME_GRAMMAR,
  validate,
  validateAgent,
  validateDataClasses,
  validateOutput,
  validateToolName,
} from "./index";

describe("SPEC_IDS and validate", () => {
  it("SPEC_IDS is the sorted keys of specs", () => {
    expect(SPEC_IDS.length).toBeGreaterThan(0);
    expect([...SPEC_IDS]).toEqual(Object.keys(specs).sort());
  });

  it("validate accepts a valid value and rejects an invalid one with code and path", () => {
    const ok = readFixtureJson<unknown>("run-handle/v0/valid/typical.json");
    expect(validate("run-handle", ok)).toEqual({ ok: true, value: ok });
    const bad = validate("run-handle", "nope");
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.issues[0]).toMatchObject({ code: "invalid_format", path: [] });
  });

  it.each(["no-such-spec", "", "constructor", "__proto__", "toString", "hasOwnProperty"])(
    "validate returns unknown_spec for id %j",
    (id) => {
      expect(validate(id, {})).toEqual({
        ok: false,
        issues: [{ code: "unknown_spec", path: [] }],
      });
    },
  );
});

describe("validate on hostile input", () => {
  const envelope = () => ({
    kind: "agent",
    id: "planner",
    version: "1.0.0",
    state: "active",
    author: "vendor",
    content_hash: `sha256:${"1".repeat(64)}`,
    body: {} as unknown,
  });
  const deepBody = () => {
    let body: Record<string, unknown> = {};
    for (let i = 0; i < 100_000; i++) body = { a: body };
    return body;
  };
  /** The envelope as parsed JSON text, so "__proto__" is an own key. */
  const parsed = (extra: string, body = "{}") => {
    const text = JSON.stringify({ ...envelope(), body: "BODY" }).replace('"BODY"', body);
    return JSON.parse(`${text.slice(0, -1)}${extra}}`) as unknown;
  };

  it("accepts a body nested 100,000 levels deep without throwing", () => {
    expect(validate("registry-object", { ...envelope(), body: deepBody() }).ok).toBe(true);
  });

  it("still rejects a bad field beside a body nested 100,000 levels deep", () => {
    const r = validate("registry-object", { ...envelope(), state: "nope", body: deepBody() });
    expect(r.ok).toBe(false);
  });

  it("never returns a top-level __proto__ key or a polluted prototype", () => {
    const input = parsed(',"__proto__":{"polluted":true}');
    expect(Object.hasOwn(input as object, "__proto__")).toBe(true);
    const r = validate("registry-object", input);
    if (r.ok) {
      expect(Object.hasOwn(r.value as object, "__proto__")).toBe(false);
      expect(Object.getPrototypeOf(r.value)).toBe(Object.prototype);
    } else {
      expect(r.issues.length).toBeGreaterThan(0);
    }
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("does not let a body __proto__ key change the returned body's prototype", () => {
    const r = validate("registry-object", parsed("", '{"__proto__":{"polluted":true}}'));
    if (r.ok) {
      const { body } = r.value as { body: Record<string, unknown> };
      expect([Object.prototype, null]).toContain(Object.getPrototypeOf(body));
      expect(body.polluted).toBeUndefined();
    } else {
      expect(r.issues.length).toBeGreaterThan(0);
    }
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

type Tier = "core" | "mcp" | "pack";
interface InvalidCase {
  name: string;
  why: string;
}
interface ValidCase extends InvalidCase {
  tier: Tier;
}

const TIERS: readonly string[] = ["core", "mcp", "pack"];

/** Reads specs/fixtures/tool-names/<file> as data (never imported as a module) and checks its shape. */
function loadFixture(file: "valid.json" | "invalid.json"): unknown[] {
  const data = readFixtureJson<unknown>(`tool-names/${file}`);
  if (!Array.isArray(data) || data.length === 0)
    throw new Error(`${file}: expected a non-empty array`);
  for (const entry of data) {
    const e = entry as Record<string, unknown>;
    if (typeof e.name !== "string" || typeof e.why !== "string" || e.why.length === 0) {
      throw new Error(`${file}: every entry needs a string name and a non-empty why`);
    }
    if (file === "valid.json" && !TIERS.includes(e.tier as string)) {
      throw new Error(`${file}: ${JSON.stringify(e.name)} has no core|mcp|pack tier`);
    }
  }
  return data;
}

const valid = loadFixture("valid.json") as ValidCase[];
const invalid = loadFixture("invalid.json") as InvalidCase[];

/** The parse result the C-14 grammar implies for a valid fixture name. */
function expectedParse(c: ValidCase) {
  if (c.tier === "core") return { tier: "core", name: c.name };
  const [, first, second] = c.name.split("__");
  return c.tier === "mcp"
    ? { tier: "mcp", server: first, tool: second }
    : { tier: "pack", pack: first, name: second };
}

describe("C-14 validateToolName accepts only known tools", () => {
  const unknown = [{ code: "unknown_tool", path: [] }];
  const core: readonly string[] = CoreToolName.options;
  const names = (tier: (t: Tier) => boolean) =>
    valid.filter((c) => tier(c.tier) && !core.includes(c.name)).map((c) => c.name);

  it.each([undefined, null, 1, true, {}, ["query"]])(
    "C-14 non-string %j is invalid_type",
    (name) => {
      expect(validateToolName(name, new Set())).toEqual([{ code: "invalid_type", path: [] }]);
    },
  );

  it.each(invalid.map((c) => [c.name, c.why]))("C-14 malformed %j (%s)", (name) => {
    const issues = validateToolName(name, new Set([name]));
    expect(issues.length).toBeGreaterThan(0);
    expect(issues.map((i) => i.code)).not.toContain("unknown_tool");
  });

  it.each(names((t) => t === "core"))(
    "C-14 invented core tool %j is unknown even if known",
    (n) => {
      expect(validateToolName(n, new Set([n]))).toEqual(unknown);
    },
  );

  it.each(core)("C-14 core tool %j needs no known entry", (name) => {
    expect(validateToolName(name, new Set())).toEqual([]);
  });

  it.each(names((t) => t !== "core"))("C-14 %j is accepted only when known", (name) => {
    expect(validateToolName(name, new Set([name]))).toEqual([]);
    expect(validateToolName(name, new Set())).toEqual(unknown);
    expect(validateToolName(name, new Set([`${name}x`]))).toEqual(unknown);
  });
});

describe("C-04 validateDataClasses", () => {
  type Path = (string | number)[];
  const K = DATA_CLASS_KEY;
  const ok = { type: "string", [K]: "shareable" };
  const bare = { type: "string" };
  const obj = (a: unknown) => ({ type: "object", properties: { a } });
  const missing = (path: Path) => ({ code: "missing_data_class", path });

  const nested: [string, unknown, Path][] = [
    ["properties", obj(bare), []],
    ["patternProperties", { patternProperties: { a: bare } }, []],
    [
      "nested object",
      { properties: { o: { ...obj(bare), [K]: "shareable" } } },
      ["properties", "o"],
    ],
    ["items", { items: obj(bare) }, ["items"]],
    ["prefixItems", { prefixItems: [{}, obj(bare)] }, ["prefixItems", 1]],
    ["oneOf", { oneOf: [obj(bare)] }, ["oneOf", 0]],
    ["anyOf", { anyOf: [obj(ok), obj(bare)] }, ["anyOf", 1]],
    ["allOf", { allOf: [obj(bare)] }, ["allOf", 0]],
    ["$defs", { $defs: { d: obj(bare) } }, ["$defs", "d"]],
    ["additionalProperties", { additionalProperties: obj(bare) }, ["additionalProperties"]],
    ["unevaluatedProperties", { unevaluatedProperties: obj(bare) }, ["unevaluatedProperties"]],
    ["if", { if: obj(bare) }, ["if"]],
    // biome-ignore lint/suspicious/noThenProperty: JSON Schema keyword, never awaited
    ["then", { then: obj(bare) }, ["then"]],
    ["else", { else: obj(bare) }, ["else"]],
    ["not", { not: obj(bare) }, ["not"]],
    ["contains", { contains: obj(bare) }, ["contains"]],
    ["dependentSchemas", { dependentSchemas: { x: obj(bare) } }, ["dependentSchemas", "x"]],
  ];
  it.each(nested)("C-04 finds an unclassed field under %s", (label, schema, prefix) => {
    const key = label === "patternProperties" ? label : "properties";
    expect(validateDataClasses(schema)).toEqual([missing([...prefix, key, "a"])]);
  });

  it.each([true, false, {}])("C-04 field definition %j is missing a class", (def) => {
    expect(validateDataClasses(obj(def))).toEqual([missing(["properties", "a"])]);
  });

  it.each(["secret", "", 1, null, ["shareable"], {}])("C-04 class %j is unknown", (value) => {
    expect(validateDataClasses(obj({ [K]: value }))).toEqual([
      { code: "unknown_data_class", path: ["properties", "a"] },
    ]);
  });

  it("C-04 reports every offender", () => {
    const issues = validateDataClasses({ properties: { a: bare, b: ok, c: { [K]: "secret" } } });
    expect(issues).toHaveLength(2);
    expect(issues).toEqual(
      expect.arrayContaining([
        missing(["properties", "a"]),
        { code: "unknown_data_class", path: ["properties", "c"] },
      ]),
    );
  });

  it.each(["local_only", "pseudonymizable", "shareable"])("C-04 accepts class %s", (value) => {
    expect(validateDataClasses(obj({ [K]: value }))).toEqual([]);
  });

  it.each(["properties", "patternProperties", "$ref", "$dynamicRef", "default", "enum"])(
    "C-04 a classed field named %s is an ordinary field",
    (name) => {
      expect(validateDataClasses({ properties: { [name]: ok } })).toEqual([]);
    },
  );

  it.each([
    ["enum", [{ properties: { a: 1 } }]],
    ["const", { properties: { a: 1 }, $ref: "x.json" }],
    ["default", { properties: { a: 1 } }],
    ["examples", [{ properties: { a: 1 }, $dynamicRef: "#x" }]],
  ])("C-04 sample data under %s is not a schema", (keyword, data) => {
    expect(validateDataClasses(obj({ ...ok, [keyword]: data }))).toEqual([]);
  });

  it.each(["#", "#/$defs/node"])("C-04 allows $ref %s", (ref) => {
    const schema = { ...obj({ $ref: ref, [K]: "shareable" }), $defs: { node: obj(ok) } };
    expect(validateDataClasses(schema)).toEqual([]);
  });

  it.each([
    ["$ref", "other.json"],
    ["$ref", "https://example.com/s.json"],
    ["$ref", "#/properties/a"],
    ["$ref", "#/definitions/node"],
    ["$ref", "#/$defs/node/properties/a"],
    ["$ref", "#node"],
    ["$ref", "#/$defs/a%2Fdefault"],
    ["$ref", 1],
    ["$recursiveRef", "#"],
    ["$dynamicRef", "#"],
    ["$dynamicRef", "#/$defs/node"],
  ])("C-04 rejects %s %j", (keyword, ref) => {
    expect(validateDataClasses(obj({ ...ok, [keyword]: ref }))).toEqual([
      { code: "unsupported_ref", path: ["properties", "a", keyword] },
    ]);
  });

  it.each([null, undefined, [], "schema", true, 1])("C-04 schema %j is invalid_type", (schema) => {
    expect(validateDataClasses(schema)).toEqual([{ code: "invalid_type", path: [] }]);
  });

  // Each once hid an unclassed field, or could: legacy maps, unknown keywords, and maps that are not maps.
  it.each([
    ["dependencies", { default: obj(bare) }, "unsupported_keyword"],
    ["definitions", { enum: obj(bare) }, "unsupported_keyword"],
    ["additionalItems", obj(bare), "unsupported_keyword"],
    ["madeUp", [obj(bare)], "unsupported_keyword"],
    ["__proto__", obj(bare), "unsupported_keyword"],
    ["properties", [bare], "invalid_type"],
    ["$defs", "x", "invalid_type"],
  ])("C-04 refuses keyword %s holding %j", (keyword, value, code) => {
    const schema: unknown = JSON.parse(`{${JSON.stringify(keyword)}:${JSON.stringify(value)}}`);
    expect(validateDataClasses(schema)).toEqual([{ code, path: [keyword] }]);
  });

  it("C-04 a $ref that is not a string is refused without throwing", () => {
    let nested: unknown = [];
    for (let i = 0; i < 100_000; i++) nested = [nested];
    for (const ref of [{ toString: 1 }, ["#"], nested]) {
      expect(validateDataClasses({ $ref: ref })).toEqual([
        { code: "unsupported_ref", path: ["$ref"] },
      ]);
    }
  });

  it("C-04 refuses a schema nested deeper than 128 path segments", () => {
    const items = (levels: number, bottom: unknown) => {
      let schema = bottom;
      for (let i = 0; i < levels; i++) schema = { items: schema };
      return schema;
    };
    expect(validateDataClasses(items(128, {}))).toEqual([]);
    for (const levels of [129, 100_000]) {
      const issues = validateDataClasses(items(levels, obj(bare)));
      expect(issues.map((i) => [i.code, i.path.length])).toEqual([["too_deep", 129]]);
    }
  });

  it("C-04 stops at 100 issues", () => {
    const fields = Array.from({ length: 101 }, (_, i) => [`f${i}`, bare]);
    expect(validateDataClasses({ properties: Object.fromEntries(fields) })).toHaveLength(100);
  });

  it("C-04 every published spec passes", () => {
    expect(SPEC_IDS.length).toBeGreaterThan(0);
    for (const id of SPEC_IDS) {
      const schema: unknown = JSON.parse(readRepoFile(`specs/dist/${id}.schema.json`));
      expect(validateDataClasses(schema), id).toEqual([]);
    }
  });
});

describe("@hn/validate", () => {
  it("exposes its package name", () => {
    expect(PACKAGE_NAME).toBe("@hn/validate");
  });
});

describe("C-14 tool-name grammar", () => {
  it("TOOL_NAME_CHARSET is the C-14 rule ^[a-zA-Z0-9_-]{1,64}$", () => {
    expect(TOOL_NAME_CHARSET).toBeInstanceOf(RegExp);
    expect(TOOL_NAME_CHARSET.source).toBe("^[a-zA-Z0-9_-]{1,64}$");
  });

  it("TOOL_NAME_GRAMMAR is a stateless RegExp (no g or y flag)", () => {
    expect(TOOL_NAME_GRAMMAR).toBeInstanceOf(RegExp);
    expect(TOOL_NAME_GRAMMAR.flags).not.toMatch(/[gy]/);
    expect(TOOL_NAME_GRAMMAR.test("mcp__notion__search")).toBe(true);
    expect(TOOL_NAME_GRAMMAR.test("mcp__notion__search")).toBe(true);
  });

  it("re-exports the same constants as @hn/spec-schema", () => {
    expect(TOOL_NAME_CHARSET).toBeDefined();
    expect(TOOL_NAME_GRAMMAR).toBeDefined();
    expect(TOOL_NAME_CHARSET).toBe(SPEC_SCHEMA_TOOL_NAME_CHARSET);
    expect(TOOL_NAME_GRAMMAR).toBe(SPEC_SCHEMA_TOOL_NAME_GRAMMAR);
  });

  it("every valid fixture name matches TOOL_NAME_CHARSET", () => {
    const bad = valid.filter((c) => !TOOL_NAME_CHARSET.test(c.name)).map((c) => c.name);
    expect(bad).toEqual([]);
  });

  it("every valid fixture name matches TOOL_NAME_GRAMMAR", () => {
    const bad = valid.filter((c) => !TOOL_NAME_GRAMMAR.test(c.name)).map((c) => c.name);
    expect(bad).toEqual([]);
  });

  // The length bound lives in TOOL_NAME_CHARSET (and maxLength in the emitted schema), not in the
  // grammar: a lookahead would not survive the Rust regex crate behind typify (WS01-P0-02).
  it("every invalid fixture name fails TOOL_NAME_CHARSET or TOOL_NAME_GRAMMAR", () => {
    const bad = invalid
      .filter((c) => TOOL_NAME_CHARSET.test(c.name) && TOOL_NAME_GRAMMAR.test(c.name))
      .map((c) => c.name);
    expect(bad).toEqual([]);
  });

  it("TOOL_NAME_GRAMMAR has no lookaround, so Rust regex can compile it", () => {
    expect(TOOL_NAME_GRAMMAR.source).not.toMatch(/\(\?[=!<]/);
  });

  it("parseToolName returns the fixture tier and parts for every valid name", () => {
    const mismatches = valid
      .map((c) => ({ name: c.name, expected: expectedParse(c), actual: parseToolName(c.name) }))
      .filter((r) => JSON.stringify(r.actual) !== JSON.stringify(r.expected));
    expect(mismatches).toEqual([]);
  });

  it("parseToolName returns null for every invalid name", () => {
    const bad = invalid.filter((c) => parseToolName(c.name) !== null).map((c) => c.name);
    expect(bad).toEqual([]);
  });

  it("parseToolName splits the docs examples into their parts", () => {
    expect(parseToolName("run_subagent")).toEqual({ tier: "core", name: "run_subagent" });
    expect(parseToolName("mcp__notion__search")).toEqual({
      tier: "mcp",
      server: "notion",
      tool: "search",
    });
    expect(parseToolName("pack__fitness__weekly_volume")).toEqual({
      tier: "pack",
      pack: "fitness",
      name: "weekly_volume",
    });
  });

  it("parseToolName treats bare mcp and pack as core names", () => {
    expect(parseToolName("mcp")).toEqual({ tier: "core", name: "mcp" });
    expect(parseToolName("pack")).toEqual({ tier: "core", name: "pack" });
  });
});

const agentFixture = () =>
  readFixtureJson<Record<string, unknown>>("agent-definition/v0/valid/user-proposer.json");
const KNOWN: ReadonlySet<string> = new Set([
  "mcp__calendar__list_events",
  "mcp__calendar__delete_event",
  "pack__fitness__weekly_volume",
]);
const check = (patch: Record<string, unknown>, author: "vendor" | "user" | "pack-architect") =>
  validateAgent({ ...agentFixture(), ...patch }, { author, known: KNOWN });

describe("validateAgent", () => {
  it("accepts known core, mcp and pack tools and patterns that match one", () => {
    const tools = ["query", "mcp__calendar__*", "mcp__calendar__list_events", "pack__fitness__*"];
    expect(check({ tools }, "user")).toEqual([]);
  });

  it.each(["user", "pack-architect"] as const)(
    "C-11 validator rejects run_subagent in generated definitions: %s",
    (author) => {
      expect(check({ tools: ["query", "run_subagent"] }, author)).toEqual([
        { code: "forbidden_tool", path: ["tools", 1] },
      ]);
    },
  );

  it("accepts run_subagent for an agent of the vendor", () => {
    expect(check({ tools: ["run_subagent"] }, "vendor")).toEqual([]);
  });

  it.each([
    "no_such_tool",
    "mcp__calendar__create_event",
    "pack__fitness__no_such",
    "mcp__mail__*",
    "mcp__calendar__zz*",
    "pack__calendar__*",
  ])("reports %s as unknown (C-14)", (tool) => {
    expect(check({ tools: [tool] }, "vendor")).toEqual([
      { code: "unknown_tool", path: ["tools", 0] },
    ]);
  });

  it.each(["core.PackDraft", "core.Constructor"])("refuses the outputSchema %s", (outputSchema) => {
    expect(check({ outputSchema }, "user")).toEqual([
      { code: "unknown_output_schema", path: ["outputSchema"] },
    ]);
  });

  it("reports a forbidden core tool that does not exist, and allows one that is not installed", () => {
    const disallowedTools = ["run_subagent", "mcp__mail__*", "mcp__mail__send", "run_subagnet"];
    expect(check({ disallowedTools }, "user")).toEqual([
      { code: "unknown_tool", path: ["disallowedTools", 3] },
    ]);
  });

  it("reports shape errors with their path", () => {
    expect(check({ maxTurns: 0 }, "user")).toEqual([{ code: "too_small", path: ["maxTurns"] }]);
  });

  it.each([
    null,
    undefined,
    [],
    "agent",
    JSON.parse('{"__proto__":{"tools":[]}}'),
    { ...agentFixture(), tools: null },
    { ...agentFixture(), tools: [["query"]] },
    { ...agentFixture(), outputSchema: "constructor" },
    { ...agentFixture(), outputSchema: "__proto__" },
  ])("returns issues for hostile input %# and does not throw", (body) => {
    expect(validateAgent(body, { author: "user", known: KNOWN })).not.toEqual([]);
  });

  it("accepts no tool pattern of a user's agent that matches run_subagent (C-11)", () => {
    const spawn = "run_subagent";
    const stems = Array.from({ length: spawn.length + 1 }, (_, n) => spawn.slice(0, n));
    const prefixes = ["", "mcp__", "pack__", "mcp__calendar__", "pack__fitness__"];
    const patterns = prefixes.flatMap((p) => stems.flatMap((s) => [`${p}${s}`, `${p}${s}*`]));
    const known = new Set([...KNOWN, spawn]);
    const accepted = patterns.filter(
      (tool) =>
        validateAgent({ ...agentFixture(), tools: [tool] }, { author: "user", known }).length === 0,
    );
    expect(accepted).toContain("mcp__calendar__*");
    const matching = accepted.filter((t) =>
      t.endsWith("*") ? spawn.startsWith(t.slice(0, -1)) : t === spawn,
    );
    expect(matching).toEqual([]);
  });
});

describe("validateOutput", () => {
  const turn = () => readFixtureJson<unknown>("turn-result/v0/valid/with-based-on.json");
  const proposal = () => readFixtureJson<unknown>("proposal/v0/valid/plan-of-a-day.json");

  it("checks an answer against the spec of its name", () => {
    expect(validateOutput("core.TurnResult", turn()).ok).toBe(true);
    expect(validateOutput("core.Proposal", proposal()).ok).toBe(true);
    expect(validateOutput("core.TurnResult", proposal()).ok).toBe(false);
    expect(validateOutput("core.Proposal", turn()).ok).toBe(false);
  });

  it("reports at most 100 issues", () => {
    const r = validateOutput("core.Proposal", { summary: "x", changes: Array(5000).fill({}) });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues).toHaveLength(100);
  });

  it.each(["core.PackDraft", "turn-result", "", "__proto__", "constructor", "toString"])(
    "accepts nothing for the name %j",
    (name) => {
      expect(validateOutput(name, turn())).toEqual({
        ok: false,
        issues: [{ code: "unknown_output_schema", path: [] }],
      });
    },
  );
});
