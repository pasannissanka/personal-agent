import { readFixtureJson, readRepoFile } from "@hn/testkit";
import { describe, expect, it } from "vitest";
import { CoreToolName, DataClass, specs, TOOL_NAME_GRAMMAR, ToolName } from "./index";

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

  it('registers ToolName under "tool-name" and CoreToolName under "core-tool-name"', () => {
    expect(specs["tool-name"]).toBeDefined();
    expect(specs["core-tool-name"]).toBeDefined();
    expect(specs["tool-name"]).toBe(ToolName);
    expect(specs["core-tool-name"]).toBe(CoreToolName);
  });
});

// --- Tool names (C-14) -------------------------------------------------------------------------

interface NameCase {
  name: string;
  why: string;
  tier?: "core" | "mcp" | "pack";
}

/** Reads specs/fixtures/tool-names/<file> as data (never imported as a module) and checks its shape. */
function loadNames(file: "valid.json" | "invalid.json"): NameCase[] {
  const data = readFixtureJson<unknown>(`tool-names/${file}`);
  if (!Array.isArray(data) || data.length === 0)
    throw new Error(`${file}: expected a non-empty array`);
  for (const entry of data) {
    const e = entry as Record<string, unknown>;
    if (typeof e.name !== "string" || typeof e.why !== "string") {
      throw new Error(`${file}: every entry needs a string name and why`);
    }
  }
  return data as NameCase[];
}

const validNames = loadNames("valid.json");
const invalidNames = loadNames("invalid.json");

/** The C-14 core-tier shape: lowercase snake_case starting with a letter. */
const CORE_SHAPE = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;

const CORE_TOOLS = [
  "query",
  "get_entity",
  "search",
  "propose",
  "solve",
  "memory",
  "skill",
  "run_skill_script",
  "ask_user",
  "run_subagent",
  "propose_pack",
  "catalog_search",
  "catalog_get",
  "validate_pack",
];

/** Backticked first-column names of the table under "## Core tools" in docs/architecture/04. */
function coreToolsFromDocs(): string[] {
  const lines = readRepoFile("docs/architecture/04-tools-permissions-hooks.md").split(/\r?\n/);
  const start = lines.findIndex((l) => l.trim() === "## Core tools");
  if (start < 0) throw new Error('docs/architecture/04: no "## Core tools" heading');
  const names: string[] = [];
  let inTable = false;
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith("## ")) break;
    if (!line.trimStart().startsWith("|")) {
      if (inTable) break;
      continue;
    }
    inTable = true;
    const first = line.split("|")[1]?.trim() ?? "";
    const m = /^`([^`]+)`$/.exec(first);
    if (m?.[1]) names.push(m[1]);
  }
  if (names.length === 0) throw new Error("docs/architecture/04: core tools table has no rows");
  return names;
}

describe("ToolName", () => {
  it("accepts every valid fixture name", () => {
    const bad = validNames.filter((c) => !ToolName.safeParse(c.name).success).map((c) => c.name);
    expect(bad).toEqual([]);
  });

  it("rejects every invalid fixture name", () => {
    const bad = invalidNames.filter((c) => ToolName.safeParse(c.name).success).map((c) => c.name);
    expect(bad).toEqual([]);
  });

  it.each([0, null, undefined, {}, ["query"]])("rejects non-string %j", (value) => {
    expect(ToolName.safeParse(value).success).toBe(false);
  });
});

describe("CoreToolName", () => {
  it("lists exactly the 14 core tools, in order", () => {
    expect(CoreToolName.options).toEqual(CORE_TOOLS);
  });

  it("every CoreToolName is a valid core-tier tool name", () => {
    const coreFixtures = new Set(validNames.filter((c) => c.tier === "core").map((c) => c.name));
    for (const name of CoreToolName.options) {
      expect(name).toMatch(CORE_SHAPE);
      expect(TOOL_NAME_GRAMMAR.test(name)).toBe(true);
      expect(ToolName.safeParse(name).success).toBe(true);
      expect(coreFixtures.has(name)).toBe(true);
    }
  });

  it.each(["schedule", "render_surface", "mcp__notion__search", "Query", ""])(
    "rejects %j",
    (value) => {
      expect(CoreToolName.safeParse(value).success).toBe(false);
    },
  );

  it("matches the core tools table in docs/architecture/04-tools-permissions-hooks.md", () => {
    const fromDocs = coreToolsFromDocs();
    expect(new Set(fromDocs).size).toBe(fromDocs.length);
    expect([...CoreToolName.options].sort()).toEqual([...fromDocs].sort());
  });
});
