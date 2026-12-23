import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { checkRevision, classify, PACKAGE_NAME, type Revision, runCli } from "./index";

type S = Record<string, unknown>;
const str = { type: "string" };
const int = { type: "integer" };
const nul = { type: "null" };
const obj = (properties: S, required: string[] = [], rest: S = {}) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
  ...rest,
});
const s = (rest: S = {}) => ({ type: "string", ...rest });
const at = (a: unknown) => obj({ a });
const arr = (items?: unknown) => ({ type: "array", ...(items ? { items } : {}) });
const dc = (c: string) => s({ "x-hn-data-class": c });
const refine = (...ids: string[]) => s({ "x-hn-refine": ids });
const msg = (method: string, params: unknown = obj({})) =>
  obj({ jsonrpc: s({ const: "2.0" }), method: s({ const: method }), params }, ["method"]);
const one = (...oneOf: unknown[]) => ({ oneOf });
const found = (a: unknown, b: unknown) =>
  classify(a, b)
    .map((c) => `${c.breaking ? "BREAKING" : "additive"} ${c.path}`)
    .sort();

describe("@hn/tool-schema-compat", () => {
  it("exposes its package name", () => {
    expect(PACKAGE_NAME).toBe("@hn/tool-schema-compat");
  });
});

describe("classify", () => {
  it.each<[string, unknown, unknown, string[]]>([
    ["equal schemas", at(str), at(str), []],
    ["annotations", s({ $id: "a", title: "a" }), s({ $schema: "b", description: "b" }), []],
    ["reordered untagged union", { anyOf: [int, nul] }, { anyOf: [nul, int] }, []],
    ["property removed", at(str), obj({}), ["BREAKING $.a"]],
    ["property named title removed", obj({ title: str }), obj({}), ["BREAKING $.title"]],
    ["new required property", obj({}), obj({ a: str }, ["a"]), ["BREAKING $.a"]],
    ["new optional, closed object", obj({}), at(str), ["additive $.a"]],
    [
      "new optional, open object",
      { type: "object" },
      { type: "object", properties: { a: str } },
      ["BREAKING $.a"],
    ],
    ["becomes required", at(str), obj({ a: str }, ["a"]), ["BREAKING $.a"]],
    ["becomes optional", obj({ a: str }, ["a"]), at(str), ["additive $.a"]],
    ["type changed", at(str), at(int), ["BREAKING $.a"]],
    ["pattern in array items", at(arr(str)), at(arr(s({ pattern: "x" }))), ["BREAKING $.a[]"]],
    [
      "additionalProperties schema",
      obj({}, [], { additionalProperties: str }),
      obj({}, [], { additionalProperties: int }),
      ["BREAKING $.*"],
    ],
    [
      "propertyNames schema",
      { propertyNames: s({ maxLength: 9 }) },
      { propertyNames: s({ maxLength: 8 }) },
      ["BREAKING $.<key>"],
    ],
    ["tagged variant lost", one(msg("x"), msg("y")), one(msg("x")), ["BREAKING $[method=y]"]],
    [
      "tagged variant new",
      one(msg("x"), msg("y")),
      one(msg("x"), msg("y"), msg("z")),
      ["additive $[method=z]"],
    ],
    [
      "inside a tagged variant, reordered",
      one(msg("x"), msg("run.resume", obj({ state: str }))),
      one(msg("run.resume", obj({ state: int })), msg("x")),
      ["BREAKING $[method=run.resume].params.state"],
    ],
  ])("%s", (_name, a, b, expected) => {
    expect(found(a, b)).toEqual(expected);
  });

  // [name, old, new, breaking]: the verdict only, where the path or change count is open.
  it.each<[string, unknown, unknown, boolean]>([
    ["const value lost", s({ const: "a" }), s({ const: "b" }), true],
    ["enum value lost", s({ enum: ["a", "b"] }), s({ enum: ["a"] }), true],
    ["enum value gained", s({ enum: ["a"] }), s({ enum: ["a", "b"] }), false],
    ["const widened to enum", s({ const: "a" }), s({ enum: ["a", "b"] }), false],
    ["values added to a plain string", str, s({ enum: ["a"] }), true],
    ["values dropped", s({ enum: ["a"] }), str, false],
    ...["minLength", "minimum", "exclusiveMinimum", "minItems", "minProperties"].flatMap(
      (k): [string, unknown, unknown, boolean][] => [
        [`${k} raised`, { [k]: 1 }, { [k]: 2 }, true],
        [`${k} added`, {}, { [k]: 1 }, true],
        [`${k} lowered`, { [k]: 2 }, { [k]: 1 }, false],
        [`${k} dropped`, { [k]: 1 }, {}, false],
      ],
    ),
    ...["maxLength", "maximum", "exclusiveMaximum", "maxItems", "maxProperties"].flatMap(
      (k): [string, unknown, unknown, boolean][] => [
        [`${k} lowered`, { [k]: 2 }, { [k]: 1 }, true],
        [`${k} added`, {}, { [k]: 1 }, true],
        [`${k} raised`, { [k]: 1 }, { [k]: 2 }, false],
        [`${k} dropped`, { [k]: 1 }, {}, false],
      ],
    ),
    ...["pattern", "format"].flatMap((k): [string, unknown, unknown, boolean][] => [
      [`${k} added`, str, s({ [k]: "uri" }), true],
      [`${k} changed`, s({ [k]: "uri" }), s({ [k]: "email" }), true],
      [`${k} dropped`, s({ [k]: "uri" }), str, false],
    ]),
    ["refine id added", refine("x"), refine("x", "y"), true],
    ["refine id removed", refine("x", "y"), refine("x"), false],
    ["data class stricter", dc("shareable"), dc("pseudonymizable"), false],
    ["data class strictest", dc("pseudonymizable"), dc("local_only"), false],
    ["data class looser", dc("local_only"), dc("pseudonymizable"), true],
    ["data class loosest", dc("pseudonymizable"), dc("shareable"), true],
    ["data class removed", dc("shareable"), str, true],
    ["closed object opened", obj({}), obj({}, [], { additionalProperties: true }), false],
    ["open object closed", obj({}, [], { additionalProperties: true }), obj({}), true],
    ["map closed", obj({}, [], { additionalProperties: str }), obj({}), true],
    ["items added", arr(), arr(str), true],
    ["items dropped", arr(str), arr(), false],
    ["propertyNames added", {}, { propertyNames: str }, true],
    ["propertyNames dropped", { propertyNames: str }, {}, false],
    ["untagged variant lost", { anyOf: [int, nul] }, { anyOf: [int] }, true],
    [
      "untagged variant narrowed",
      { anyOf: [int, nul] },
      { anyOf: [nul, { ...int, minimum: 1 }] },
      true,
    ],
    [
      "untagged variant widened",
      { anyOf: [{ ...int, minimum: 1 }, nul] },
      { anyOf: [nul, int] },
      false,
    ],
    ["not added", str, s({ not: { const: "a" } }), true],
    ["not removed", s({ not: { const: "a" } }), str, true],
    ["multipleOf changed", { multipleOf: 2 }, { multipleOf: 4 }, true],
  ])("%s", (_name, a, b, breaking) => {
    const changes = classify(a, b);
    expect(changes.length).toBeGreaterThan(0);
    expect(changes.some((c) => c.breaking)).toBe(breaking);
    for (const c of changes) expect(c.change).not.toBe("");
  });

  it.each([null, "x", 3, undefined, []])("throws on non-object input %j", (bad) => {
    expect(() => classify(bad, {})).toThrow(/object/i);
    expect(() => classify({}, bad)).toThrow(/object/i);
  });

  it("sees a new required run.resume param in the real dist schema", () => {
    const f = new URL("../../../specs/dist/ipc-host-request.schema.json", import.meta.url);
    const real = JSON.parse(readFileSync(f, "utf8"));
    const next = structuredClone(real);
    const resume = next.oneOf.find(
      (v: { properties: { method: { const: string } } }) =>
        v.properties.method.const === "run.resume",
    );
    resume.properties.params.properties.added_by_test = str;
    resume.properties.params.required.push("added_by_test");

    expect(classify(real, structuredClone(real))).toEqual([]);
    const changes = classify(real, next);
    expect(changes.map((c) => c.breaking)).toEqual([true]);
    expect(changes[0]?.path).toContain("run.resume");
  });
});

describe("checkRevision", () => {
  const id = "ipc-response";
  const log = "# Changelog\n\n## Unreleased\n\n- Added `ipc-response` v0: no upcaster.\n";
  const rev = (schema: unknown, rest: Partial<Revision> = {}): Revision => ({
    specs: new Map(schema ? [[id, schema]] : []),
    versions: new Map([[id, [0]]]),
    changelog: log,
    migrations: [],
    ...rest,
  });
  const noted = `${log}- Changed \`${id}\`.\n`;
  const bumped = { versions: new Map([[id, [0, 1]]]), changelog: noted };
  const migrated = { ...bumped, migrations: [`${id}/v1.ts`] };
  const before = rev(at(str));
  const additive = obj({ a: str, b: str });
  const breaking = at(int);

  it.each<[string, Revision, Revision]>([
    ["nothing changed", before, before],
    ["additive change with a changelog line", before, rev(additive, { changelog: noted })],
    ["new spec with a changelog line", rev(undefined), rev(at(str), { changelog: noted })],
    ["removed spec with a changelog line", before, rev(undefined, { changelog: noted })],
    ["breaking with bump and migration", before, rev(breaking, migrated)],
    [
      "breaking with bump and a no-upcaster line",
      before,
      rev(breaking, { ...bumped, changelog: `${log}- \`${id}\`: No Upcaster.\n` }),
    ],
    [
      "no base versions counts as 0",
      rev(at(str), { versions: new Map() }),
      rev(breaking, migrated),
    ],
  ])("passes: %s", (_name, base, head) => {
    const r = checkRevision(base, head);
    expect(r.code).toBe(0);
    expect(r.out.at(-1)).toMatch(/^schema-compat: ok/);
  });

  it.each<[string, Revision, Revision, string?]>([
    ["additive change, no changelog line", before, rev(additive)],
    [
      "only an unrelated line edited",
      before,
      rev(additive, { changelog: log.replace("Changelog", "Log") }),
    ],
    [
      "line names a longer id",
      before,
      rev(additive, { changelog: `${log}- Changed \`${id}-x\`.\n` }),
    ],
    ["line lacks backticks", before, rev(additive, { changelog: `${log}- Changed ${id}.\n` })],
    ["new spec, no line", rev(undefined), rev(at(str))],
    ["removed spec, no line", before, rev(undefined)],
    ["breaking, no changelog line", before, rev(breaking, { ...migrated, changelog: log }), "$.a"],
    [
      "breaking, no bump",
      before,
      rev(breaking, { changelog: noted, migrations: [`${id}/v0.ts`] }),
      "$.a",
    ],
    [
      "breaking, base version dropped",
      before,
      rev(breaking, { ...migrated, versions: new Map([[id, [1]]]) }),
      "$.a",
    ],
    [
      "breaking, versions gone",
      rev(at(str), { versions: new Map() }),
      rev(breaking, { ...migrated, versions: new Map() }),
      "$.a",
    ],
    ["breaking, old no-upcaster line only", before, rev(breaking, bumped), "$.a"],
    [
      "breaking, migration for another version",
      before,
      rev(breaking, { ...bumped, migrations: [`${id}/v0.ts`] }),
      "$.a",
    ],
    [
      "breaking, migration for another spec",
      before,
      rev(breaking, { ...bumped, migrations: [`${id}-x/v1.ts`] }),
      "$.a",
    ],
  ])("fails: %s", (_name, base, head, path) => {
    const r = checkRevision(base, head);
    expect(r.code).toBe(1);
    expect(r.out.some((line) => line.includes(id))).toBe(true);
    if (path) expect(r.out.join("\n")).toContain(path);
  });
});

describe("runCli", () => {
  const files: S = { old: obj({ a: str, z: str }), new: obj({ a: str, b: str }) };
  const read = (p: string) => files[p];

  it("prints one line per change and a summary; exits 0", () => {
    const { code, out } = runCli(["old", "new"], read);
    expect(code).toBe(0);
    expect(out).toHaveLength(3);
    expect(out.slice(0, 2).sort()).toEqual([
      expect.stringMatching(/^BREAKING .*\$\.z/),
      expect.stringMatching(/^additive .*\$\.b/),
    ]);
    expect(out[2]).toBe("schema-compat: 1 breaking, 1 additive");
  });

  it.each([[[]], [["old"]], [["old", "new", "x"]]])("returns 2 with usage for %j", (argv) => {
    const r = runCli(argv, read);
    expect(r.code).toBe(2);
    expect(r.out.join("\n")).toMatch(/usage/i);
  });
});

describe("unions that grow from one variant", () => {
  const frame = (method: string) => ({
    type: "object",
    properties: { jsonrpc: { const: "2.0" }, method: { const: method } },
    required: ["jsonrpc", "method"],
    additionalProperties: false,
  });

  it.each([[["a", "b"]], [["b", "a"]]])(
    "tags by method, not by the shared jsonrpc: %j",
    (methods) => {
      const changes = classify({ oneOf: [frame("a")] }, { oneOf: methods.map(frame) });
      expect(changes).toEqual([
        { path: "$[method=b]", change: expect.any(String), breaking: false },
      ]);
    },
  );
});
