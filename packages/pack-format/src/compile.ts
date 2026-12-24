import { DataClass, type RegistryAuthor, type RegistryKind, RegistryObject } from "@hn/spec-schema";
import { canonicalJson } from "./canonical";
import { contextFile, type JsonObject, OBJECT_DIRS, type Pack, type PackDoc } from "./codec";
import { PackError } from "./errors";
import { type Line, readLines, textOf } from "./markdown";

export interface CompileOptions {
  /** Only a claim: the registry takes the author from the caller it authenticated (ADR-0038). */
  author: RegistryAuthor;
  /** Hex SHA-256 of UTF-8 text. The caller brings it, because this package uses no platform API. */
  sha256: (text: string) => string;
}

function promptOf(path: string, { body }: PackDoc): string {
  if (!body.includes("<!--")) return body;
  const lines = readLines(path, body);
  if (lines.some((l) => l.marker)) throw new PackError("pack.invalid_comment", path);
  return textOf(lines);
}

/** Blank to Markdown, which `trim` is not: that also takes a no-break space. */
const isBlank = ({ text }: Line) => /^[ \t]*$/.test(text);

/** A first or second level heading in any form: `#`, underlined, or HTML. */
function isHeading({ kind, text }: Line, before?: Line): boolean {
  if (kind !== "text") return false;
  if (/^ {0,3}#{1,2}(?:\s|$)/.test(text) || /<h[12]\b/i.test(text)) return true;
  // Under a bullet, a quote or another heading, `---` is a rule or an empty bullet.
  const paragraph = before?.kind === "text" && !isBlank(before);
  return (
    paragraph &&
    /^ {0,3}(?:=+|-+)\s*$/.test(text) &&
    !/^ {0,3}(?:[-*+] +\S|>|#{1,6} )/.test(before.text)
  );
}

/**
 * A section is a `## ` heading, its marker as the next line that is not blank, and text. Any other heading of the first
 * two levels is refused, because its text would silently get the data class of the section before it (C-04). Authors'
 * comments go before the first section.
 */
function sectionsOf(path: string, context: string): JsonObject[] {
  const refuse = () => new PackError("pack.invalid_section", path);
  const lines = readLines(path, context);
  const starts = lines.flatMap((l, i) => (isHeading(l, lines[i - 1]) ? [i] : []));
  const before = lines.slice(0, starts[0]);
  if (textOf(before) || before.some((l) => l.marker)) throw refuse();
  const ids = new Set<string>();
  return starts.map((start, i) => {
    const [heading, ...body] = lines.slice(start, starts[i + 1]);
    const title = /^## ([^\n]*\S)/.exec(heading?.text ?? "")?.[1]?.trim();
    const [mark, ...rest] = body.slice(body.findIndex((l) => !isBlank(l)));
    const dataClass = DataClass.safeParse(mark?.marker?.dataClass);
    const id = mark?.marker?.id ?? "";
    // No comments either: one of them could be a marker with a mistake in it.
    const clean = rest.every((l) => l.kind === "text" || l.kind === "code");
    if (!title || !dataClass.success || ids.has(id) || !clean) throw refuse();
    ids.add(id);
    return { id, title, dataClass: dataClass.data, text: textOf(rest) };
  });
}

const ENVELOPE = ["kind", "id", "pack", "state", "author", "content_hash"];

/** The names a manifest lists must be the files that are there, so that none is lost unseen. */
function checkList(listed: unknown, docs: readonly PackDoc[]): void {
  if (listed === undefined) return;
  const names = docs.map((d) => d.name);
  const valid = Array.isArray(listed) && listed.every((n) => typeof n === "string");
  if (!valid || canonicalJson([...listed].sort()) !== canonicalJson(names))
    throw new PackError("pack.list_mismatch", "pack.json");
}

/**
 * Turns a pack into registry objects, all `draft`: the pack first, then agents, skills, memory and the object folders.
 *
 * - The pack's body is `{ manifest, system }`: no registry kind fits a system prompt.
 * - An agent's body is its frontmatter without `name`, `pack` and `version`, plus `prompt`. There is no `promptHash`:
 *   it needs the resolved tool descriptions.
 * - The memory body is `{ scope, sections }`, and every section has a data class (C-04).
 * - `<!-- -->` comments in prompts and in the context are guidance for authors and are left out. Other text that a
 *   Markdown view hides, such as `[//]: # (x)` and invisible characters, stays in, and so do comments in skills. So an
 *   approval must show people the source of these objects, with invisible characters made visible (C-29).
 * - A skill's body is its frontmatter plus `body` and `files`; an object folder's is the file without `version`.
 * - A file without its own `version` takes the pack's.
 * - Hooks and MCP servers are refused with `pack.unsupported` until their bodies are specified (P4).
 */
export function compilePack(pack: Pack, { author, sha256 }: CompileOptions): RegistryObject[] {
  const { manifest } = pack;
  if (pack.hooks) throw new PackError("pack.unsupported", "hooks/hooks.json");
  if (pack.mcp) throw new PackError("pack.unsupported", ".mcp.json");
  const homenode = (manifest.homenode ?? {}) as JsonObject;
  checkList(homenode.agents, pack.agents);
  checkList(homenode.system, pack.system);

  const make = (
    path: string,
    kind: RegistryKind,
    id: unknown,
    body: JsonObject,
    version: unknown = manifest.version,
  ): RegistryObject => {
    const owner = kind === "pack" ? {} : { pack: manifest.name };
    const content = { kind, id, ...owner, version, author, body };
    const content_hash = `sha256:${sha256(canonicalJson(content))}`;
    const object = RegistryObject.safeParse({ ...content, state: "draft", content_hash });
    if (!object.success) throw new PackError("pack.invalid_object", path);
    return object.data;
  };
  /** The frontmatter without what the envelope holds. */
  const split = (path: string, doc: PackDoc) => {
    const { name = doc.name, pack: owner = manifest.name, version, ...meta } = doc.meta;
    if (name !== doc.name || owner !== manifest.name)
      throw new PackError("pack.name_mismatch", path);
    return { version, meta };
  };

  const system = pack.system.map((doc) => {
    const path = `system/${doc.name}.md`;
    split(path, doc);
    return { ...doc.meta, name: doc.name, prompt: promptOf(path, doc) };
  });
  const objects = [make("pack.json", "pack", manifest.name, { manifest, system })];
  for (const doc of pack.agents) {
    const path = `agents/${doc.name}.md`;
    const { version, meta } = split(path, doc);
    const body = { ...meta, prompt: promptOf(path, doc) };
    objects.push(make(path, "agent", doc.name, body, version));
  }
  for (const doc of pack.skills) {
    const path = `skills/${doc.name}/SKILL.md`;
    const { version, meta } = split(path, doc);
    const body = { ...meta, body: doc.body, files: doc.files };
    objects.push(make(path, "skill", doc.name, body, version));
  }
  if (pack.context !== undefined) {
    const path = contextFile(manifest);
    const [id, scope] = path === "HOME.md" ? ["home", "global"] : ["pack", "pack"];
    objects.push(make(path, "memory", id, { scope, sections: sectionsOf(path, pack.context) }));
  }
  for (const { dir, name, value } of pack.objects) {
    const { version, ...body } = value;
    // The folder and file name decide these, so a claim in the file could only mislead a reader.
    if (ENVELOPE.some((key) => Object.hasOwn(body, key)))
      throw new PackError("pack.invalid_object", `${dir}/${name}.json`);
    objects.push(make(`${dir}/${name}.json`, OBJECT_DIRS[dir], name, body, version));
  }
  return objects;
}
