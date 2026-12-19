/**
 * @hn/tool-codegen: Generates specs/dist JSON Schema and committed Rust types (typify) into crates/hn-specs/src/generated.
 * Zone: dev · Workstream: WS01 · Constraints: C-18, C-24
 * Architecture: docs/architecture/11-contracts.md
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

export const PACKAGE_NAME = "@hn/tool-codegen" as const;

const SPEC_ID = /^[a-z][a-z0-9-]*$/;
const SUFFIX = ".schema.json";
const DRAFT = "https://json-schema.org/draft/2020-12/schema";
/** Absolute root $id (JSON Schema 2020-12); unversioned until spec versioning lands (WS01-P0-05). */
const ID_BASE = "urn:hn:spec:";

/** Render each spec to `<id>.schema.json` text, sorted by file name. Same input, same bytes. */
export function renderSpecs(specs: Readonly<Record<string, z.ZodType>>): Map<string, string> {
  const out = new Map<string, string>();
  for (const id of Object.keys(specs).sort()) {
    if (!SPEC_ID.test(id))
      throw new Error(`codegen: spec id ${JSON.stringify(id)} must match ${SPEC_ID}`);
    const schema = specs[id] as z.ZodType;
    const { $schema: _drop, ...body } = z.toJSONSchema(schema, { target: "draft-2020-12" });
    const doc = { $schema: DRAFT, $id: `${ID_BASE}${id}`, ...body };
    out.set(`${id}${SUFFIX}`, `${JSON.stringify(doc, null, 2)}\n`);
  }
  return out;
}

function onDisk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(SUFFIX))
    .sort();
}

/** Compare rendered output with the `*.schema.json` files in dir. */
export function diffDist(
  dir: string,
  rendered: Map<string, string>,
): { missing: string[]; changed: string[]; stale: string[] } {
  const present = new Set(onDisk(dir));
  const missing: string[] = [];
  const changed: string[] = [];
  for (const [name, text] of [...rendered].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (!present.has(name)) missing.push(name);
    else if (readFileSync(join(dir, name), "utf8") !== text) changed.push(name);
  }
  const stale = [...present].filter((f) => !rendered.has(f));
  return { missing, changed, stale };
}

/** Make dir match the rendered output: write what differs, delete stale `*.schema.json` (C-18). */
export function writeDist(
  dir: string,
  rendered: Map<string, string>,
): { written: string[]; removed: string[] } {
  const { missing, changed, stale } = diffDist(dir, rendered);
  mkdirSync(dir, { recursive: true });
  const written = [...missing, ...changed].sort();
  for (const name of written) writeFileSync(join(dir, name), rendered.get(name) as string);
  for (const name of stale) rmSync(join(dir, name));
  return { written, removed: stale };
}

/** Runs `cmd args` in `opts.cwd`; returns the exit status, or null when the process could not start. */
export type RunCommand = (
  cmd: string,
  args: readonly string[],
  opts: { cwd: string },
) => number | null;

/**
 * Runs hn-specs-gen (tools/codegen/rust) to write, or with `check` to diff, crates/hn-specs/src/generated from
 * specs/dist (typify, ADR-0009). Returns the exit status; a process that could not start fails closed with 1.
 */
export function runRustGen(opts: { root: string; check: boolean }, run: RunCommand): number {
  const args = [
    "run",
    "--quiet",
    "--locked",
    "-p",
    "hn-specs-gen",
    "--",
    "specs/dist",
    "crates/hn-specs/src/generated",
  ];
  if (opts.check) args.push("--check");
  return run("cargo", args, { cwd: opts.root }) ?? 1;
}
