import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RegistryObject } from "@hn/spec-schema";
import { describe, expect, it } from "vitest";
import { readPack, renderCorePack } from "./core-pack.ts";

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

  it("changes when one character of a prompt changes", () => {
    const before = files();
    const path = "agents/coordinator.md";
    const changed = { ...before, [path]: `${before[path]}!` };
    expect(renderCorePack(changed)).not.toBe(renderCorePack(before));
  });
});
