import { listFixtureDirs, listFixtures, readFixture, readRepoFile } from "@hn/testkit";
import { describe, expect, it } from "vitest";
import { decodePack, encodePack, OBJECT_DIRS, type Pack, type PackFiles } from "./codec";
import { PackError } from "./errors";

const read = (paths: string[], reader: (path: string) => string, root: string): PackFiles =>
  Object.fromEntries(paths.map((path) => [path, reader(`${root}/${path}`)]));
const docs = ["README.md", "CHANGELOG.md", "AGENTS.md", "CLAUDE.md", "package.json"];
const agents = ["coordinator", "pack-architect"].map((n) => `agents/${n}.md`);
const system = ["harness", "reader", "compaction", "session-summary"].map((n) => `system/${n}.md`);
const core = ["pack.json", "HOME.md", ...agents, ...system, ...docs];
const fixturePack = (name: string): [string, PackFiles, string[]] => {
  const root = `packs/${name}`;
  const agentFiles = listFixtures(`${root}/agents`).map((f) => `agents/${f}`);
  const paths = [...listFixtures(root), ...agentFiles];
  return [name, read(paths, readFixture, root), ["README.md", "intent.md"]];
};

// Strings that YAML would read as something else when written without quotes.
const tricky = {
  yes: "yes",
  float: "1.0",
  date: "2026-01-01",
  nothing: "null",
  punctuated: "key: value # not a comment",
  lines: "first line\nsecond line\n",
};
const doc = (meta: object, body = "Body.") =>
  `---\n${Object.entries(meta)
    .map(([k, v]) => `${k}: ${JSON.stringify(v)}`)
    .join("\n")}\n---\n\n${body}\n`;
const manifest = JSON.stringify({ name: "synthetic", version: "0.1.0" });
const synthetic: PackFiles = {
  "pack.json": manifest,
  "PACK.md": "## Notes\n\n<!-- hn:section id=notes dataClass=shareable -->\n- A note\n",
  "agents/helper.md": doc({ name: "helper", ...tricky }),
  "skills/tidy/SKILL.md": doc({ name: "tidy", description: "Tidies." }),
  "skills/tidy/scripts/run.sh": "echo tidy\n",
  "hooks/hooks.json": JSON.stringify({ hooks: { Stop: [] } }),
  // biome-ignore lint/suspicious/noTemplateCurlyInString: a literal vault reference
  ".mcp.json": JSON.stringify({ mcpServers: { x: { env: { KEY: "${vault:x}" } } } }),
  ...Object.fromEntries(
    Object.keys(OBJECT_DIRS).map((dir) => [`${dir}/one.json`, JSON.stringify({ id: "one" })]),
  ),
};

/** The PackError that `run` throws; any other error fails the test as itself. */
function refusal(run: () => unknown): PackError {
  try {
    run();
  } catch (error) {
    if (error instanceof PackError) return error;
    throw error;
  }
  throw new Error("nothing was thrown");
}

describe("decodePack and encodePack", () => {
  it.each([
    ["core", read(core, readRepoFile, "packs/core"), docs] as const,
    ...listFixtureDirs("packs").map(fixturePack),
  ])("round-trips the %s pack and lists the other files", (_name, files, ignored) => {
    const decoded = decodePack(files);
    expect([...decoded.ignored].sort()).toEqual([...ignored].sort());
    expect(decodePack(encodePack(decoded.pack))).toEqual({ pack: decoded.pack, ignored: [] });
  });

  it("round-trips every part of a pack and keeps frontmatter strings as strings", () => {
    const { pack } = decodePack(synthetic);
    expect(pack.agents[0]?.meta).toEqual({ name: "helper", ...tricky });
    expect(pack.skills[0]?.files).toEqual({ "scripts/run.sh": "echo tidy\n" });
    expect(pack.objects).toHaveLength(Object.keys(OBJECT_DIRS).length);
    expect([pack.context, pack.hooks, pack.mcp]).not.toContain(undefined);
    expect(decodePack(encodePack(pack)).pack).toEqual(pack);
  });

  it("reads CRLF line ends and a BOM as LF", () => {
    const windows = Object.entries(synthetic).map(([path, text]) => [
      path,
      path.endsWith(".sh") ? text : `\uFEFF${text.replaceAll("\n", "\r\n")}`,
    ]);
    expect(decodePack(Object.fromEntries(windows))).toEqual(decodePack(synthetic));
  });

  it.each<[string, (pack: Pack) => void]>([
    ["a body with a blank first line", (p) => Object.assign(p.agents[0] ?? {}, { body: "\nx" })],
    ["NaN in the meta", (p) => Object.assign(p.agents[0]?.meta ?? {}, { n: Number.NaN })],
    ["a name with a slash", (p) => Object.assign(p.agents[0] ?? {}, { name: "a/b" })],
  ])("refuses to encode %s", (_label, spoil) => {
    const { pack } = decodePack(synthetic);
    spoil(pack);
    expect(refusal(() => encodePack(pack)).code).toBe("pack.not_encodable");
  });

  const agent = (text: string): PackFiles => ({ "pack.json": manifest, "agents/a.md": text });
  const extra = (path: string): PackFiles => ({ "pack.json": manifest, [path]: "{}" });
  const home = JSON.stringify({ name: "p", homenode: { memory: { global: "HOME.md" } } });
  it.each<[string, PackFiles, string, string | RegExp]>([
    ["no pack.json", {}, "missing_manifest", "pack.json"],
    ["bad JSON", { "pack.json": "{" }, "invalid_json", "pack.json"],
    ["an array manifest", { "pack.json": "[]" }, "invalid_json", "pack.json"],
    ["a number too large", { "pack.json": '{"a":1e400}' }, "invalid_json", "pack.json"],
    ["no frontmatter", agent("Body."), "invalid_frontmatter", "agents/a.md"],
    ["unclosed frontmatter", agent("---\na: 1\n"), "invalid_frontmatter", "agents/a.md"],
    ["duplicate keys", agent("---\na: 1\na: 2\n---\n"), "invalid_frontmatter", "agents/a.md"],
    ["an alias", agent("---\na: &x 1\nb: *x\n---\n"), "invalid_frontmatter", "agents/a.md"],
    ["an unknown tag", agent("---\na: !x 1\n---\n"), "invalid_frontmatter", "agents/a.md"],
    ["a list", agent("---\n- a\n---\n"), "invalid_frontmatter", "agents/a.md"],
    ["agents/x.txt", extra("agents/x.txt"), "unexpected_file", "agents/x.txt"],
    ["a nested object", extra("tools/a/b.json"), "unexpected_file", "tools/a/b.json"],
    ["no SKILL.md", extra("skills/s/notes.md"), "unexpected_file", /^skills\/s/],
    [
      "PACK.md beside HOME.md",
      { "pack.json": home, "HOME.md": "", "PACK.md": "" },
      "unexpected_file",
      "PACK.md",
    ],
  ])("refuses %s", (_label, files, code, path) => {
    const error = refusal(() => decodePack(files));
    expect(error.code).toBe(`pack.${code}`);
    expect(error.path).toMatch(path);
  });

  it("keeps the path and the content out of the error message", () => {
    const files = { "pack.json": manifest, "agents/canary-path.md": "---\ncanary-text: [\n---\n" };
    const error = refusal(() => decodePack(files));
    expect(error.message).toBe(error.code);
  });
});
