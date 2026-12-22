import { readRepoFile } from "@hn/testkit";
import { describe, expect, it } from "vitest";
import {
  RegistryAuthor,
  RegistryKind,
  RegistryObject,
  RegistryState,
  specs,
  ToolName,
} from "./index";

const KINDS = [
  "pack",
  "agent",
  "skill",
  "tool",
  "hook",
  "permission",
  "mcp_server",
  "memory",
  "trigger",
  "entity_type",
  "lens",
  "query",
  "engine",
  "surface",
];
const STATES = ["draft", "validated", "shadow", "active", "deprecated", "retired"];

const adr = () => readRepoFile("docs/adr/0007-ship-specs-not-use-cases.md");
const adrLine = (start: string): string => {
  const line = adr()
    .split(/\r?\n/)
    .find((l) => l.startsWith(start));
  if (!line) throw new Error(`ADR-0007: no line starting "${start}"`);
  return line;
};

const base = {
  kind: "agent",
  id: "day-planner",
  version: "1.0.0",
  state: "draft",
  author: "user",
  content_hash: `sha256:${"a".repeat(64)}`,
  body: {},
};
const accepts = (patch: Record<string, unknown>) =>
  RegistryObject.safeParse({ ...base, ...patch }).success;

describe("registry-object (ADR-0007)", () => {
  it("is published under its spec id", () => {
    expect(RegistryObject).toBeDefined();
    expect(specs["registry-object"]).toBe(RegistryObject);
  });

  it("lists the 14 kinds of ADR-0007, in order", () => {
    const fromAdr = [...adrLine("- 14 kinds.").matchAll(/`([a-z_]+)`/g)].map((m) => m[1]);
    expect(fromAdr).toEqual(KINDS);
    expect(RegistryKind.options).toEqual(KINDS);
  });

  it("lists the lifecycle states of ADR-0007, in order", () => {
    const line = adrLine("- Lifecycle:");
    expect(line).toContain(STATES.join(" → "));
    expect(RegistryState.options).toEqual(STATES);
  });

  it("lists the three authors", () => {
    expect(RegistryAuthor.options).toEqual(["vendor", "pack-architect", "user"]);
  });

  it.each(KINDS)("accepts kind %s, with and without an owning pack", (kind) => {
    expect(accepts({ kind })).toBe(true);
    expect(accepts({ kind, pack: "work_todos" })).toBe(true);
  });

  it.each(["a", "day-planner", "work_todos", "a1-b_2", "a".repeat(28), "a".repeat(64)])(
    "accepts id %s, which is a tool-name segment (C-14)",
    (id) => {
      expect(accepts({ id })).toBe(true);
      const tool = `pack__${id}__${id}`;
      expect(ToolName.safeParse(tool).success).toBe(tool.length <= 64);
    },
  );

  it.each(["0.0.0", "1.2.3", "10.20.30"])("accepts version %s", (version) => {
    expect(accepts({ version })).toBe(true);
  });

  const badIds = ["", "a__b", "Day", "1day", "_day", "day_", "day-", "a.b", "a".repeat(65)];
  const rejected: [string, unknown][] = [
    ["extra", 1],
    ["kind", "connector"],
    ["kind", "policy"],
    ...badIds.map((v): [string, unknown] => ["id", v]),
    ...badIds.map((v): [string, unknown] => ["pack", v]),
    ...["1.0", "01.0.0", "1.00.0", "1.0.0-rc.1", "1.0.0+1", "v1.0.0"].map(
      (v): [string, unknown] => ["version", v],
    ),
    ["state", "deleted"],
    ["author", "agent"],
    ["content_hash", "a".repeat(64)],
    ["content_hash", `sha256:${"a".repeat(63)}`],
    ["content_hash", `sha256:${"A".repeat(64)}`],
    ["body", "text"],
  ];
  it.each(rejected)("rejects %s = %j", (field, value) => {
    expect(RegistryObject).toBeDefined();
    expect(accepts({ [field]: value })).toBe(false);
  });

  it.each(Object.keys(base))("requires %s", (field) => {
    expect(RegistryObject).toBeDefined();
    expect(accepts({ [field]: undefined })).toBe(false);
  });
});
