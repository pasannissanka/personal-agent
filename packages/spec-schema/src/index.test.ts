import { describe, expect, it } from "vitest";
import { DataClass, specs } from "./index";

const SPEC_ID = /^[a-z][a-z0-9-]*$/;

describe("DataClass", () => {
  it.each(["local_only", "pseudonymizable", "shareable"])("accepts %s", (value) => {
    expect(DataClass.safeParse(value).success).toBe(true);
  });

  it.each(["", "LOCAL_ONLY", "local-only", "public", "secret", 0, null, undefined])(
    "rejects %j",
    (value) => {
      expect(DataClass.safeParse(value).success).toBe(false);
    },
  );

  it("lists exactly the three data classes", () => {
    expect([...DataClass.options].sort()).toEqual(["local_only", "pseudonymizable", "shareable"]);
  });
});

describe("specs registry", () => {
  it("is non-empty", () => {
    expect(Object.keys(specs).length).toBeGreaterThan(0);
  });

  it("uses kebab-case spec ids for every key", () => {
    const bad = Object.keys(specs).filter((id) => !SPEC_ID.test(id));
    expect(bad).toEqual([]);
  });

  it("maps every id to a Zod schema", () => {
    for (const schema of Object.values(specs)) {
      expect(typeof schema.safeParse).toBe("function");
    }
  });

  it('registers DataClass under "data-class"', () => {
    expect(specs["data-class"]).toBe(DataClass);
  });
});
