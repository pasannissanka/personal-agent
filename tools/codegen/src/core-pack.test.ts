import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentDefinition, RegistryObject } from "@hn/spec-schema";
import { describe, expect, it } from "vitest";
import { readPack, renderAgentFile, renderCorePack } from "./core-pack.ts";

const root = join(import.meta.dirname, "../../..");
const files = () => readPack(join(root, "packs/core"));

describe("core pack compiler", () => {
  it("reads every file by its path with /, without node_modules", () => {
    const dir = mkdtempSync(join(tmpdir(), "hn-pack-"));
    for (const sub of ["agents", "node_modules/x"]) mkdirSync(join(dir, sub), { recursive: true });
    for (const file of ["pack.json", "agents/a.md", "node_modules/x/y.md"])
      writeFileSync(join(dir, file), file);
    expect(readPack(dir)).toEqual({ "pack.json": "pack.json", "agents/a.md": "agents/a.md" });
    rmSync(dir, { recursive: true, force: true });
  });

  it("compiles packs/core to vendor registry objects, the same each time", () => {
    const text = renderCorePack(files());
    const objects = (JSON.parse(text) as unknown[]).map((o) => RegistryObject.parse(o));
    expect(objects.map((o) => [o.kind, o.id, o.author])).toEqual([
      ["pack", "core", "vendor"],
      ["agent", "coordinator", "vendor"],
      ["agent", "pack-architect", "vendor"],
      ["memory", "home", "vendor"],
      ["query", "events-today", "vendor"],
      ["query", "open-tasks", "vendor"],
      ["query", "plan-today", "vendor"],
      ["surface", "today", "vendor"],
    ]);
    expect(renderCorePack(files())).toBe(text);
    expect(text.endsWith("]\n")).toBe(true);
  });

  it("writes a short array of plain values on one line, as biome format does", () => {
    const path = "agents/coordinator.md";
    const names = Array.from({ length: 12 }, (_, i) => `synthetic_tool_${i}`).join(", ");
    const long = files()[path]?.replace(/^tools: .*$/m, `tools: [${names}]`) ?? "";
    const lines = renderCorePack({ ...files(), [path]: long }).split("\n");
    expect(lines).toContain('      "tools": ["catalog_search", "catalog_get", "validate_pack"],');
    expect(lines).toContain('      "tools": [');
    expect(lines).toContain('      "disallowedTools": [],');
  });

  it.each<[string, string, string, string, RegExp]>([
    [
      "a pointer to nothing",
      "surfaces/today.json",
      "/plan/rows",
      "/plan/nothing",
      /surfaces\/today\.json: unknown_field /,
    ],
    [
      "a query that is not in the pack",
      "surfaces/today.json",
      '"open-tasks"',
      '"nobody"',
      /surfaces\/today\.json: unknown_query /,
    ],
    [
      "a query without what it shows",
      "queries/open-tasks.json",
      '"title"',
      '"due"',
      /surfaces\/today\.json: unknown_field /,
    ],
    [
      "arguments for a query",
      "surfaces/today.json",
      '"query": "open-tasks"',
      '"query": "open-tasks", "args": { "status": "todo" }',
      /surfaces\/today\.json: query_args /,
    ],
    [
      "a query on an unknown field",
      "queries/plan-today.json",
      '"block_type"',
      '"nothing"',
      /queries\/plan-today\.json: /,
    ],
    [
      "C-13 a Button",
      "surfaces/today.json",
      '"component": "Text",\n      "id": "task",\n      "text": {\n        "path": "/title"\n      }',
      '"component": "Button",\n      "id": "task",\n      "label": "Done",\n      "command": "complete-task"',
      /surfaces\/today\.json: unknown_command /,
    ],
  ])("refuses %s, and names the file", (_what, path, from, to, message) => {
    const text = files()[path] ?? "";
    expect(text).toContain(from);
    expect(() => renderCorePack({ ...files(), [path]: text.replace(from, to) })).toThrow(message);
  });

  it("changes when one character of a prompt changes", () => {
    const before = files();
    const path = "agents/coordinator.md";
    const changed = { ...before, [path]: `${before[path]}!` };
    expect(renderCorePack(changed)).not.toBe(renderCorePack(before));
  });
});

describe("the day planner as a file for hn agents add", () => {
  const pack = () => readPack(join(root, "specs/fixtures/packs/day-planner"));

  it("holds the agent without the notes of its authors, in the form of the agent spec", () => {
    const text = renderAgentFile(pack(), "day-planner");
    const { kind, id, body } = JSON.parse(text);
    expect([kind, id]).toEqual(["agent", "day-planner"]);
    expect(AgentDefinition.parse(body)).toEqual(body);
    expect(body.prompt).not.toContain("<!--");
    expect(renderAgentFile(pack(), "day-planner")).toBe(text);
  });

  it("is no part of the core pack", () => {
    expect(renderCorePack(files())).not.toContain('"id": "day-planner"');
  });

  it("refuses an unknown agent and a field that no agent has", () => {
    expect(() => renderAgentFile(pack(), "nobody")).toThrow(/no agent/);
    const path = "agents/day-planner.md";
    const extra = pack()[path]?.replace("mode: proposer", "mode: proposer\nrole: planner") ?? "";
    expect(() => renderAgentFile({ ...pack(), [path]: extra }, "day-planner")).toThrow(/role/);
  });
});
