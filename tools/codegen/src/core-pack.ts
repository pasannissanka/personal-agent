import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { compilePack, decodePack } from "@hn/pack-format";
import { AgentDefinition } from "@hn/spec-schema";

const COLUMNS = 100;
/** A list of only strings and numbers, one on each line. A string holds no line break in JSON. */
const FLAT_LIST = /^(.*)\[\n((?: +["\d-].*\n)+) *\](,?)$/gm;

/** Every file of a pack's folder by its path in it, with `/`. */
export function readPack(dir: string): Record<string, string> {
  const files = readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)).split(sep).join("/"))
    .filter((path) => !path.split("/").includes("node_modules"))
    .sort();
  return Object.fromEntries(files.map((path) => [path, readFileSync(join(dir, path), "utf8")]));
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/** As `biome format` wants it: a short list on one line. */
function render(value: unknown): string {
  const text = JSON.stringify(value, null, 2).replace(FLAT_LIST, (all, start, items, end) => {
    const line = `${start}[${items.trim().replace(/\n */g, " ")}]${end}`;
    return line.length <= COLUMNS ? line : all;
  });
  return `${text}\n`;
}

/** The core pack as registry objects for the host, which has no pack parser (C-30). Same input, same bytes. */
export const renderCorePack = (files: Record<string, string>): string =>
  render(compilePack(decodePack(files).pack, { author: "vendor", sha256 }));

/**
 * One agent of a pack as the file that `hn agents add` takes. `status` is a note of the authors for prompt-guard and no
 * field of an agent, so it stays out.
 */
export function renderAgentFile(files: Record<string, string>, id: string): string {
  const objects = compilePack(decodePack(files).pack, { author: "user", sha256 });
  const agent = objects.find((object) => object.kind === "agent" && object.id === id);
  if (!agent) throw new Error(`the pack has no agent ${id}`);
  const { status: _, ...body } = agent.body;
  return render({
    kind: agent.kind,
    id,
    version: agent.version,
    body: AgentDefinition.parse(body),
  });
}
