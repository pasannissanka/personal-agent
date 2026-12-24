import { parseDocument, stringify } from "yaml";
import { canonicalJson } from "./canonical";
import { PackError } from "./errors";

export type Json = string | number | boolean | null | Json[] | JsonObject;
export type JsonObject = { [key: string]: Json };

/** A Markdown file with YAML frontmatter. `body` has no blank lines at its start and no white space at its end. */
export interface PackDoc {
  /** The file name without `.md`; for a skill, its folder. */
  name: string;
  meta: JsonObject;
  body: string;
}

/** Folders of one JSON object per file, and the registry kind of each. */
export const OBJECT_DIRS = {
  tools: "tool",
  "entity-types": "entity_type",
  lenses: "lens",
  queries: "query",
  triggers: "trigger",
  permissions: "permission",
  surfaces: "surface",
} as const;
export type ObjectDir = keyof typeof OBJECT_DIRS;

/** A pack's content, without file layout. Every list is sorted by name. */
export interface Pack {
  manifest: JsonObject;
  /** `PACK.md`, or `HOME.md` in a pack whose manifest names it as the global memory. */
  context?: string;
  agents: PackDoc[];
  /** Prompts that are not agents. */
  system: PackDoc[];
  /** `files` holds the skill's other files, by path inside its folder. */
  skills: (PackDoc & { files: Record<string, string> })[];
  hooks?: JsonObject;
  mcp?: JsonObject;
  objects: { dir: ObjectDir; name: string; value: JsonObject }[];
}

/** File text by path inside the pack, with `/` between folders. */
export type PackFiles = Record<string, string>;

// Limits in characters; a pack is text that people read. The library checks YAML keys in quadratic time.
const MAX = {
  files: 2000,
  file: 1_000_000,
  pack: 8_000_000,
  frontmatter: 16_000,
  allFrontmatter: 200_000,
  depth: 32,
};

const SEGMENT = /^(?!(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$))[\w.-]*[\w-]$/i;
/** For files that are only listed: no way out of the pack, and nothing invisible. */
const LISTED = /^(?!\.{1,2}$)[^\\\p{C}]+$/u;
const LAYOUT = [
  "pack.json",
  "PACK.md",
  "HOME.md",
  ".mcp.json",
  "agents",
  "system",
  "skills",
  "hooks",
];

/** Refuses paths that leave the pack, or that name one file on some systems and another file on others. */
function checkPaths(paths: readonly string[]): void {
  const layout = new Map([...LAYOUT, ...Object.keys(OBJECT_DIRS)].map((n) => [n.toLowerCase(), n]));
  const files = new Set(paths.map((p) => p.toLowerCase()));
  const spelling = new Map<string, string>();
  for (const path of paths) {
    const parts = path.split("/");
    const top = layout.get(parts[0]?.toLowerCase() ?? "") ?? parts[0];
    const allowed = layout.has(parts[0]?.toLowerCase() ?? "") ? SEGMENT : LISTED;
    let bad = parts.length > 16 || top !== parts[0] || !parts.every((p) => allowed.test(p));
    for (let i = 1; i <= parts.length && !bad; i++) {
      const prefix = parts.slice(0, i).join("/");
      const key = prefix.toLowerCase();
      const known = spelling.get(key) ?? prefix;
      spelling.set(key, prefix);
      bad = known !== prefix || (i < parts.length && files.has(key));
    }
    if (bad) throw new PackError("pack.unexpected_file", path);
  }
}

/** Throws on what a registry object cannot hold as it is: 1e400 (Infinity), deep nesting and `__proto__`. */
function checkValue(value: unknown, depth = 0): void {
  if (depth > MAX.depth || (typeof value === "number" && !Number.isFinite(value)))
    throw new TypeError("not a pack value");
  if (typeof value !== "object" || value === null) return;
  if (Object.hasOwn(value, "__proto__")) throw new TypeError("not a pack value");
  for (const inner of Object.values(value)) checkValue(inner, depth + 1);
}

const isObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const byName = (a: { name: string }, b: { name: string }) => (a.name < b.name ? -1 : 1);
const plain = (text: string) => text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
const isDir = (dir: string): dir is ObjectDir => Object.hasOwn(OBJECT_DIRS, dir);

function parseJson(path: string, text: string): JsonObject {
  let value: unknown;
  try {
    const parsed: unknown = JSON.parse(plain(text));
    checkValue(parsed);
    value = parsed;
  } catch {
    // Handled below: the parser's own message quotes the file (C-26).
  }
  if (!isObject(value)) throw new PackError("pack.invalid_json", path);
  return value;
}

function parseMeta(yaml: string): unknown {
  // Without stringKeys the library prints a key that is not a string to stderr (C-26).
  const options = {
    schema: "core",
    prettyErrors: false,
    stringKeys: true,
    logLevel: "error",
  } as const;
  const doc = parseDocument(yaml, options);
  // An unknown tag is only a warning. No aliases: a few lines of them can grow into gigabytes.
  if (doc.errors.length > 0 || doc.warnings.length > 0) return undefined;
  const value: unknown = doc.toJS({ maxAliasCount: 0 });
  checkValue(value);
  return value;
}

function parseDoc(path: string, name: string, text: string, budget: { left: number }): PackDoc {
  const parts = /^---\n([\s\S]*?)\n---(?:\n([\s\S]*))?$/.exec(plain(text));
  const size = parts?.[1]?.length ?? 0;
  budget.left -= size;
  if (size > MAX.frontmatter || budget.left < 0) throw new PackError("pack.too_large", path);
  let meta: unknown;
  try {
    meta = parts ? parseMeta(parts[1] as string) : undefined;
  } catch {
    // Handled below.
  }
  if (!parts || !isObject(meta)) throw new PackError("pack.invalid_frontmatter", path);
  return { name, meta, body: trimBody(parts[2] ?? "") };
}

const trimBody = (text: string) => text.replace(/^(?:[ \t]*\n)+/, "").trimEnd();
const writeDoc = ({ meta, body }: PackDoc) =>
  `---\n${stringify(meta, { schema: "core", aliasDuplicateObjects: false })}---\n\n${body}\n`;
const writeJson = (value: JsonObject) => `${JSON.stringify(value, null, 2)}\n`;

/** `HOME.md` or `PACK.md`, whichever holds the pack's context. */
export function contextFile(manifest: JsonObject): string {
  const { homenode } = manifest;
  const memory = isObject(homenode) ? homenode.memory : undefined;
  return isObject(memory) && memory.global === "HOME.md" ? "HOME.md" : "PACK.md";
}

/**
 * Reads a pack. Files outside the layout (README, CHANGELOG) are listed in `ignored`; an unknown file inside one of
 * its folders is refused. Comments in the frontmatter are lost, and in JSON the last of two equal keys wins, so show
 * people the compiled objects and not the files.
 */
export function decodePack(files: Readonly<PackFiles>): { pack: Pack; ignored: string[] } {
  const paths = Object.keys(files);
  const sizes = Object.values(files).map((text) => text.length);
  const total = sizes.reduce((sum, size) => sum + size, 0);
  if (paths.length > MAX.files || total > MAX.pack || sizes.some((size) => size > MAX.file))
    throw new PackError("pack.too_large", "pack.json");
  checkPaths(paths);
  const manifestText = Object.hasOwn(files, "pack.json") ? files["pack.json"] : undefined;
  if (manifestText === undefined) throw new PackError("pack.missing_manifest", "pack.json");
  const manifest = parseJson("pack.json", manifestText);
  const context = contextFile(manifest);
  const pack: Pack = { manifest, agents: [], system: [], skills: [], objects: [] };
  const extra = new Map<string, [string, string][]>();
  const ignored: string[] = [];
  const budget = { left: MAX.allFrontmatter };

  for (const [path, text] of Object.entries(files)) {
    const parts = path.split("/");
    const [dir = "", file = "", ...rest] = parts;
    const unexpected = () => new PackError("pack.unexpected_file", path);

    if (path === "pack.json") continue;
    if (path === context) pack.context = trimBody(plain(text));
    else if (path === "PACK.md") throw unexpected();
    else if (path === ".mcp.json") pack.mcp = parseJson(path, text);
    else if (path === "hooks/hooks.json") pack.hooks = parseJson(path, text);
    else if (parts.length === 1) ignored.push(path);
    else if (dir === "agents" || dir === "system") {
      if (rest.length > 0 || !file.endsWith(".md")) throw unexpected();
      pack[dir].push(parseDoc(path, file.slice(0, -3), text, budget));
    } else if (dir === "skills") {
      if (rest.length === 0) throw unexpected();
      if (rest.join("/") === "SKILL.md")
        pack.skills.push({ ...parseDoc(path, file, text, budget), files: {} });
      else {
        const entries = extra.get(file) ?? [];
        entries.push([rest.join("/"), text]);
        extra.set(file, entries);
      }
    } else if (isDir(dir)) {
      if (rest.length > 0 || !file.endsWith(".json")) throw unexpected();
      pack.objects.push({ dir, name: file.slice(0, -5), value: parseJson(path, text) });
    } else if (dir === "hooks") throw unexpected();
    else ignored.push(path);
  }

  for (const [name, entries] of extra) {
    const skill = pack.skills.find((s) => s.name === name);
    if (!skill) throw new PackError("pack.unexpected_file", `skills/${name}/${entries[0]?.[0]}`);
    skill.files = Object.fromEntries(entries);
  }
  for (const docs of [pack.agents, pack.system, pack.skills]) docs.sort(byName);
  pack.objects.sort((a, b) => (a.dir === b.dir ? byName(a, b) : a.dir < b.dir ? -1 : 1));
  return { pack, ignored: ignored.sort() };
}

/** Writes a pack. Throws `pack.not_encodable` when reading the result would not give the same pack. */
export function encodePack(pack: Pack): PackFiles {
  try {
    const files: [string, string][] = [["pack.json", writeJson(pack.manifest)]];
    if (pack.context !== undefined) files.push([contextFile(pack.manifest), `${pack.context}\n`]);
    if (pack.hooks) files.push(["hooks/hooks.json", writeJson(pack.hooks)]);
    if (pack.mcp) files.push([".mcp.json", writeJson(pack.mcp)]);
    for (const dir of ["agents", "system"] as const)
      for (const doc of pack[dir]) files.push([`${dir}/${doc.name}.md`, writeDoc(doc)]);
    for (const skill of pack.skills) {
      files.push([`skills/${skill.name}/SKILL.md`, writeDoc(skill)]);
      for (const [path, text] of Object.entries(skill.files))
        files.push([`skills/${skill.name}/${path}`, text]);
    }
    for (const { dir, name, value } of pack.objects)
      files.push([`${dir}/${name}.json`, writeJson(value)]);
    const result = Object.fromEntries(files);
    if (canonicalJson(decodePack(result).pack) === canonicalJson(pack)) return result;
  } catch {
    // Handled below.
  }
  throw new PackError("pack.not_encodable", "pack.json");
}
