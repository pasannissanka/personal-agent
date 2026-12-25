import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { compilePack, decodePack } from "@hn/pack-format";

const COLUMNS = 100;
/** A list of only strings and numbers, one on each line. A string holds no line break in JSON. */
const FLAT_LIST = /^(.*)\[\n((?: +(?:"(?:[^"\\]|\\.)*"|-?[\d.e+-]+),?\n)+) *\](,?)$/gm;

/** Every file of a pack's folder by its path in it, with `/`. */
export function readPack(dir: string): Record<string, string> {
  const files = readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)).split(sep).join("/"))
    .filter((path) => !path.split("/").includes("node_modules"))
    .sort();
  return Object.fromEntries(files.map((path) => [path, readFileSync(join(dir, path), "utf8")]));
}

/** The core pack as registry objects for the host, which has no pack parser (C-30). Same input, same bytes. */
export function renderCorePack(files: Record<string, string>): string {
  const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
  const objects = compilePack(decodePack(files).pack, { author: "vendor", sha256 });
  // As `biome format` wants it: a short list on one line.
  const text = JSON.stringify(objects, null, 2).replace(FLAT_LIST, (all, start, items, end) => {
    const line = `${start}[${items.trim().replace(/\n */g, " ")}]${end}`;
    return line.length <= COLUMNS ? line : all;
  });
  return `${text}\n`;
}
