/** The list of all files of a node bundle, with their hashes (ADR-0054). */
import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { join } from "node:path";

export const MANIFEST = "manifest.json";

export type BundleFile =
  { path: string; sha256: string; bytes: number } | { path: string; link: string };

export interface Manifest {
  format: 1;
  version: string;
  /** As Node names them: `linux-x64`, `win32-x64`. */
  target: string;
  /** The skeleton places tasks and does not optimise. */
  solver: "cp-sat" | "skeleton";
  /** No release yet: nobody has signed this. */
  build: "unsigned test build";
  files: BundleFile[];
}

/** Every file below `root` but the manifest, in the same order on every machine. */
export function listFiles(root: string): BundleFile[] {
  const files: BundleFile[] = [];
  const walk = (inside: string) => {
    for (const name of readdirSync(join(root, inside))) {
      const path = inside ? `${inside}/${name}` : name;
      const full = join(root, path);
      const stat = lstatSync(full);
      if (stat.isDirectory()) walk(path);
      else if (stat.isSymbolicLink()) files.push({ path, link: readlinkSync(full) });
      else if (path !== MANIFEST) {
        const data = readFileSync(full);
        const sha256 = createHash("sha256").update(data).digest("hex");
        files.push({ path, sha256, bytes: data.length });
      }
    }
  };
  walk("");
  return files.sort((a, b) => (a.path < b.path ? -1 : 1));
}

/** What differs between the folder and its manifest: missing, changed and unknown files. Empty when it is whole. */
export function differences(root: string, manifest: Manifest): string[] {
  const listed = new Map(manifest.files.map((file) => [file.path, JSON.stringify(file)]));
  const found = new Map(listFiles(root).map((file) => [file.path, JSON.stringify(file)]));
  const wrong = [...listed].filter(([path, file]) => found.get(path) !== file);
  const unknown = [...found.keys()].filter((path) => !listed.has(path));
  return [
    ...wrong.map(([path]) => `${found.has(path) ? "changed" : "missing"}: ${path}`),
    ...unknown.map((path) => `not listed: ${path}`),
  ];
}
