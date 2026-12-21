import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { diffSchemas, PACKAGE_NAME, runCli } from "./index";

const obj = (properties: Record<string, unknown>) => ({ type: "object", properties });
const str = { type: "string" };

describe("@hn/tool-schema-compat", () => {
  it("exposes its package name", () => {
    expect(PACKAGE_NAME).toBe("@hn/tool-schema-compat");
  });
});

describe("diffSchemas", () => {
  it("reports nothing for identical schemas", () => {
    const s = obj({ a: str });
    expect(diffSchemas(s, s)).toEqual({ added: [], removed: [] });
  });

  it("reports added and removed top-level fields, sorted", () => {
    expect(diffSchemas(obj({ a: str, z: str }), obj({ a: str, c: str, b: str }))).toEqual({
      added: ["b", "c"],
      removed: ["z"],
    });
  });

  it("includes parent and nested paths", () => {
    const d = diffSchemas(obj({}), obj({ coordinates: obj({ lat: str }) }));
    expect(d.added).toEqual(["coordinates", "coordinates.lat"]);
  });

  it("adds [] for array items", () => {
    const old = obj({ participants: { type: "array", items: obj({}) } });
    const next = obj({ participants: { type: "array", items: obj({ email: str }) } });
    expect(diffSchemas(old, next)).toEqual({ added: ["participants[].email"], removed: [] });
  });

  it("merges oneOf/anyOf/allOf variants at the same path", () => {
    const next = { oneOf: [obj({ a: str }), obj({ b: str })], anyOf: [obj({ c: str })] };
    expect(diffSchemas(obj({}), next).added).toEqual(["a", "b", "c"]);
    expect(diffSchemas({ allOf: [obj({ a: str })] }, obj({ a: str }))).toEqual({
      added: [],
      removed: [],
    });
  });

  it.each([null, "x", 3, undefined])("throws on non-object input %j", (bad) => {
    expect(() => diffSchemas(bad, {})).toThrow();
    expect(() => diffSchemas({}, bad)).toThrow();
  });

  it("finds no change between a real dist schema and itself", () => {
    const f = new URL("../../../specs/dist/trait-located.schema.json", import.meta.url);
    const s = JSON.parse(readFileSync(f, "utf8"));
    expect(diffSchemas(s, s)).toEqual({ added: [], removed: [] });
    expect(diffSchemas({ type: "object" }, s).added).toContain("coordinates.lat");
  });
});

describe("runCli", () => {
  const files: Record<string, unknown> = {
    old: obj({ a: str, z: str }),
    new: obj({ a: str, b: str }),
  };
  const read = (p: string) => files[p];

  it("prints additions, removals and a summary; exits 0", () => {
    expect(runCli(["old", "new"], read)).toEqual({
      code: 0,
      out: ["+ b", "- z", "schema-compat: 1 added, 1 removed"],
    });
  });

  it("returns 2 with a usage line on the wrong arg count", () => {
    for (const argv of [[], ["old"], ["old", "new", "x"]]) {
      const r = runCli(argv, read);
      expect(r.code).toBe(2);
      expect(r.out.join("\n")).toMatch(/usage/i);
    }
  });
});
