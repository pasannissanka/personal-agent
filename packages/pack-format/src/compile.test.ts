import { specs } from "@hn/spec-schema";
import { readRepoFile } from "@hn/testkit";
import { describe, expect, it } from "vitest";
import { decodePack, type PackFiles } from "./codec";
import { compilePack } from "./compile";
import { PackError } from "./errors";

const digest = "a".repeat(64);
const compile = (files: PackFiles, seen: string[] = []) =>
  compilePack(decodePack(files).pack, {
    author: "vendor",
    sha256: (text) => {
      seen.push(text);
      return digest;
    },
  });
const canonical = (v: unknown): string => {
  if (typeof v !== "object" || v === null) return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  const defined = Object.entries(v).filter(([, x]) => x !== undefined);
  const entries = defined.sort(([a], [b]) => (a < b ? -1 : 1));
  return `{${entries.map(([k, x]) => `${JSON.stringify(k)}:${canonical(x)}`).join(",")}}`;
};

const systemNames = ["compaction", "harness", "reader", "session-summary"];
const paths = [
  "pack.json",
  "HOME.md",
  ...["coordinator", "pack-architect"].map((n) => `agents/${n}.md`),
  ...systemNames.map((n) => `system/${n}.md`),
  ...["events-today", "open-tasks", "plan-today"].map((n) => `queries/${n}.json`),
  "surfaces/today.json",
];
const core: PackFiles = Object.fromEntries(paths.map((p) => [p, readRepoFile(`packs/core/${p}`)]));
const body = (files: PackFiles, kind: string) =>
  compile(files).find((o) => o.kind === kind)?.body as Record<string, unknown>;

const manifest = (more: object = {}) => JSON.stringify({ name: "p", version: "0.2.0", ...more });
const agent = (front = "name: a", text = "Body.") => `---\n${front}\n---\n\n${text}\n`;
const base: PackFiles = { "pack.json": manifest(), "agents/a.md": agent() };
const section = (id = "one", dataClass = "shareable") =>
  `## One\n\n<!-- hn:section id=${id} dataClass=${dataClass} -->\n- x\n`;

describe("compilePack", () => {
  it("compiles the core pack to valid draft registry objects", () => {
    const objects = compile(core);
    for (const o of objects) expect(specs["registry-object"]?.safeParse(o).error).toBeUndefined();
    expect(objects.map((o) => `${o.kind} ${o.id} ${o.pack} ${o.state}`)).toEqual([
      "pack core undefined draft",
      "agent coordinator core draft",
      "agent pack-architect core draft",
      "memory home core draft",
      "query events-today core draft",
      "query open-tasks core draft",
      "query plan-today core draft",
      "surface today core draft",
    ]);
  });

  it("puts the system prompts in the pack body and leaves authoring comments out", () => {
    const [pack, ...rest] = compile(core);
    const { system } = (pack?.body ?? {}) as { system: object };
    const list = Array.isArray(system)
      ? system
      : Object.entries(system).map(([name, value]) => ({ name, ...value }));
    expect(list.map((s) => s.name).sort()).toEqual(systemNames);
    for (const s of list) expect(s.prompt).toContain("# ");
    const prompts = JSON.stringify([system, rest]);
    expect(prompts).not.toContain("<!--");
    expect(prompts).toContain("You are the main agent of a personal node.");
  });

  it("gives the core memory a global scope and six classed sections", () => {
    const memory = body(core, "memory") as { scope: string; sections: object[] };
    expect(memory.scope).toBe("global");
    const expected = [
      ["profile", "Profile", "pseudonymizable"],
      ["goals", "Goals", "pseudonymizable"],
      ["preferences", "Standing preferences", "shareable"],
      ["rules", "Rules (always / never)", "pseudonymizable"],
      ["agent-notes", "Notes for agents", "pseudonymizable"],
      ["private", "Private notes", "local_only"],
    ].map(([id, title, dataClass]) => expect.objectContaining({ id, title, dataClass }));
    expect(memory.sections).toEqual(expected);
  });

  it("compiles PACK.md to a pack-scoped memory", () => {
    const memory = compile({ ...base, "PACK.md": section() }).find((o) => o.kind === "memory");
    expect(memory).toMatchObject({ id: "pack", body: { scope: "pack" } });
  });

  it("keeps blank lines and rules in a section", () => {
    const text = "- x\n\nMore.\n\n---\n\nEnd.";
    const files = { ...base, "PACK.md": section().replace("- x", text) };
    expect(body(files, "memory")).toMatchObject({ sections: [{ text }] });
  });

  it.each([
    ["its own version", "name: a\npack: p\nversion: 1.2.3", "1.2.3"],
    ["the pack's version", "name: a", "0.2.0"],
  ])("gives an agent %s, outside the body", (_label, front, version) => {
    const object = compile({ ...base, "agents/a.md": agent(front) })[1];
    expect(object?.version).toBe(version);
    expect(object?.body).toEqual({ prompt: "Body." });
  });

  it("compiles a skill with its files, and an object folder", () => {
    const [, , skill, tool] = compile({
      ...base,
      "skills/s/SKILL.md": agent("name: s\ndescription: d", "<!-- kept -->"),
      "skills/s/ref/a.md": "A\n",
      "tools/t.json": '{"version":"1.0.0","risk":"read"}',
    });
    const files = { "ref/a.md": "A\n" };
    expect(skill).toMatchObject({ kind: "skill", id: "s", version: "0.2.0" });
    expect(skill?.body).toEqual({ description: "d", body: "<!-- kept -->", files });
    expect(tool).toMatchObject({ kind: "tool", id: "t", version: "1.0.0", body: { risk: "read" } });
  });

  it("hashes the canonical JSON of each object, whatever the order of the files", () => {
    const seen: string[] = [];
    const objects = compile(core, seen);
    for (const { state, content_hash, ...content } of objects) {
      expect(seen).toContain(canonical(content));
      expect(content_hash).toBe(`sha256:${digest}`);
    }
    expect(compile(Object.fromEntries(Object.entries(core).reverse()))).toEqual(objects);
  });

  const context = (text: string) => ({ "PACK.md": text });
  const lists = (homenode: object) => ({ "pack.json": manifest({ homenode }) });
  const file = (front: string, text?: string) => ({ "agents/a.md": agent(front, text) });
  it.each<[string, PackFiles, string, string]>([
    ["another meta.name", file("name: b"), "name_mismatch", "agents/a.md"],
    ["another meta.pack", file("name: a\npack: q"), "name_mismatch", "agents/a.md"],
    ["another agent list", lists({ agents: ["b"] }), "list_mismatch", "pack.json"],
    ["another system list", lists({ system: ["b"] }), "list_mismatch", "pack.json"],
    ["a section without a marker", context("## One\n\n- x\n"), "invalid_section", "PACK.md"],
    ["an unknown dataClass", context(section("one", "public")), "invalid_section", "PACK.md"],
    ["a repeated id", context(section() + section()), "invalid_section", "PACK.md"],
    ["text before a section", context(`x\n\n${section()}`), "invalid_section", "PACK.md"],
    ["an unclosed comment", file("name: a", "<!-- x"), "invalid_comment", "agents/a.md"],
    ["hooks", { "hooks/hooks.json": "{}" }, "unsupported", "hooks/hooks.json"],
    ["MCP servers", { ".mcp.json": "{}" }, "unsupported", ".mcp.json"],
    ["a bad id", { "agents/A__b.md": agent("name: A__b") }, "invalid_object", "agents/A__b.md"],
    ["a bad version", file('name: a\nversion: "1.0"'), "invalid_object", "agents/a.md"],
  ])("refuses %s", (_label, files, code, path) => {
    let thrown: unknown;
    try {
      compile({ ...base, ...files });
    } catch (error) {
      if (!(error instanceof PackError)) throw error;
      thrown = error;
    }
    expect(thrown).toMatchObject({ code: `pack.${code}`, path });
  });
});
