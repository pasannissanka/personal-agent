import {
  TOOL_NAME_CHARSET as SPEC_SCHEMA_TOOL_NAME_CHARSET,
  TOOL_NAME_GRAMMAR as SPEC_SCHEMA_TOOL_NAME_GRAMMAR,
  specs,
} from "@hn/spec-schema";
import { readFixtureJson } from "@hn/testkit";
import { describe, expect, it } from "vitest";
import {
  PACKAGE_NAME,
  parseToolName,
  SPEC_IDS,
  TOOL_NAME_CHARSET,
  TOOL_NAME_GRAMMAR,
  validateSpec,
} from "./index";

describe("SPEC_IDS and validateSpec", () => {
  it("SPEC_IDS is the sorted keys of specs", () => {
    expect(SPEC_IDS.length).toBeGreaterThan(0);
    expect([...SPEC_IDS]).toEqual(Object.keys(specs).sort());
  });

  it("validateSpec accepts a valid value and rejects an invalid one with code and path", () => {
    const ok = readFixtureJson<unknown>("run-handle/v0/valid/typical.json");
    expect(validateSpec("run-handle", ok)).toEqual({ ok: true, value: ok });
    const bad = validateSpec("run-handle", "nope");
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.issues[0]).toMatchObject({ code: "invalid_format", path: [] });
  });

  it("validateSpec throws naming an unknown id", () => {
    expect(() => validateSpec("no-such-spec", {})).toThrow(/no-such-spec/);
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
