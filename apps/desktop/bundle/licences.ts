/** Collects the licence texts of everything that a node bundle ships. Whatever has no text stops the build. */
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";

/** A program or library that comes neither from npm nor from crates.io. Its text lies in `licences/`. */
export interface NativePart {
  name: string;
  version: string;
  licence: string;
  text: string;
  source: string;
  /** Where the repository pins this version. A test compares the two. */
  pin?: { file: string; text: string };
  /** Which shared libraries are this part or hold it. Without it the part is in every bundle. */
  libraries?: string;
}

export interface Part {
  name: string;
  version: string;
  licence: string;
  source: string;
  /** The files with the texts. */
  texts: string[];
}

const TEXTS = join(import.meta.dirname, "licences");
const IS_TEXT = /^(licen[cs]e|copying|notice|unlicense)/i;

export const nativeParts = (): NativePart[] =>
  JSON.parse(readFileSync(join(TEXTS, "native.json"), "utf8"));

function textsIn(folder: string, name: string): string[] {
  const texts = readdirSync(folder).filter((file) => IS_TEXT.test(file));
  if (texts.length === 0) throw new Error(`${name} has no licence text in ${folder}`);
  return texts.sort().map((file) => join(folder, file));
}

/** The npm packages that `bun build` took files from, by its metafile. The paths in it start at `cwd`. */
export function npmParts(metafile: { inputs: Record<string, unknown> }, cwd: string): Part[] {
  const folders = new Set<string>();
  for (const input of Object.keys(metafile.inputs)) {
    const folder = /^.*node_modules\/(?:@[^/]+\/)?[^/]+(?=\/)/.exec(
      input.replaceAll("\\", "/"),
    )?.[0];
    if (folder) folders.add(resolve(cwd, folder));
  }
  return [...folders].map((folder) => {
    const { name, version, license } = JSON.parse(
      readFileSync(join(folder, "package.json"), "utf8"),
    );
    if (typeof license !== "string") throw new Error(`${name} names no licence`);
    const source = `https://www.npmjs.com/package/${name}/v/${version}`;
    return { name, version, licence: license, source, texts: textsIn(folder, name) };
  });
}

interface CargoPackage {
  name: string;
  version: string;
  license: string | null;
  source: string | null;
  manifest_path: string;
}

/** The crates in the programs: `tree` has a line `name vversion` for each that is linked, `metadata` knows them all. */
export function cargoParts(metadata: { packages: CargoPackage[] }, tree: string): Part[] {
  const linked = new Set(tree.split("\n").map((line) => line.split(" ").slice(0, 2).join(" ")));
  return metadata.packages
    .filter(({ name, version, source }) => source && linked.has(`${name} v${version}`))
    .map(({ name, version, license, manifest_path }) => {
      if (!license) throw new Error(`${name} names no licence`);
      const source = `https://crates.io/crates/${name}/${version}`;
      return {
        name,
        version,
        licence: license,
        source,
        texts: textsIn(dirname(manifest_path), name),
      };
    });
}

/** The other parts of a bundle with these shared libraries. Each library must belong to one. */
export function partsOfLibraries(libraries: readonly string[], parts = nativeParts()): Part[] {
  const holds = ({ libraries: pattern }: NativePart, library: string) =>
    pattern !== undefined && new RegExp(pattern).test(library);
  const strange = libraries.find((library) => !parts.some((part) => holds(part, library)));
  if (strange) throw new Error(`${strange} belongs to no part in licences/native.json`);
  return parts
    .filter((part) => !part.libraries || libraries.some((library) => holds(part, library)))
    .map(({ name, version, licence, source, text }) => {
      const file = join(TEXTS, text);
      if (!existsSync(file)) throw new Error(`${name} has no licence text ${text}`);
      return { name, version, licence, source, texts: [file] };
    });
}

/** Writes the texts and an index of all parts to `folder`. */
export function writeLicences(folder: string, parts: readonly Part[]): void {
  mkdirSync(folder, { recursive: true });
  const unique = new Map(parts.map((part) => [`${part.name} ${part.version}`, part]));
  const entries = [...unique].sort(([a], [b]) => (a < b ? -1 : 1));
  const lines = entries.map(([title, { licence, source, texts }]) => {
    const files = texts.map((text) => {
      const own = title.replaceAll(/[^A-Za-z0-9.@-]+/g, "_");
      const file = texts.length === 1 ? `${own}.txt` : `${own}.${text.split(/[\\/]/).at(-1)}.txt`;
      copyFileSync(text, join(folder, file));
      return file;
    });
    return `${title}\n  Licence: ${licence}\n  Source: ${source}\n  Text: ${files.join(", ")}\n`;
  });
  writeFileSync(
    join(folder, "index.txt"),
    `What this bundle contains besides Home Node\n\n${lines.join("\n")}`,
  );
}
