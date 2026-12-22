/// <reference types="node" />
/**
 * Fixture and repo-file readers for tests. Node-only (tests run under Vitest on Node), so shared-zone
 * packages read fixtures through here instead of importing node: built-ins themselves (C-24).
 * Paths are repo-relative and confined: absolute paths, drive letters and `..` segments are rejected.
 */
import { readdirSync, readFileSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

/** Repository root (this file is packages/testkit/src/fixtures.ts). */
const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const FIXTURES_ROOT = resolve(REPO_ROOT, "specs", "fixtures");

/** Resolves `relPath` under `root`, refusing anything that is not a plain relative path inside it. */
function confine(root: string, relPath: string): string {
  if (relPath.length === 0) throw new Error("testkit: empty path");
  if (/^(?:[/\\]|[a-zA-Z]:)/.test(relPath) || relPath.includes("\0")) {
    throw new Error(`testkit: absolute path refused: ${JSON.stringify(relPath)}`);
  }
  const segments = relPath.split(/[/\\]/);
  if (segments.includes("..")) {
    throw new Error(`testkit: '..' segment refused: ${JSON.stringify(relPath)}`);
  }
  // Accept either separator on every OS: POSIX resolve treats `\` as a filename character.
  const full = resolve(root, ...segments);
  const rel = relative(root, full);
  if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || resolve(root, rel) !== full) {
    throw new Error(`testkit: path escapes its root: ${JSON.stringify(relPath)}`);
  }
  return full;
}

/** UTF-8 text of `specs/fixtures/<relPath>`. */
export function readFixture(relPath: string): string {
  return readFileSync(confine(FIXTURES_ROOT, relPath), "utf8");
}

/** Parsed JSON of `specs/fixtures/<relPath>`. The caller owns the shape check; `T` is not validated. */
export function readFixtureJson<T = unknown>(relPath: string): T {
  return JSON.parse(readFixture(relPath)) as T;
}

/** UTF-8 text of `<repo root>/<relPath>` (e.g. a doc a test keeps in step with code). */
export function readRepoFile(relPath: string): string {
  return readFileSync(confine(REPO_ROOT, relPath), "utf8");
}

/**
 * Sorted names of the subdirectories directly inside `specs/fixtures/<relDir>`; no argument lists the
 * fixtures root. A missing directory is an error.
 */
export function listFixtureDirs(relDir?: string): string[] {
  const dir = relDir === undefined ? FIXTURES_ROOT : confine(FIXTURES_ROOT, relDir);
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

/**
 * Sorted names of the regular files directly inside `specs/fixtures/<relDir>` (no subdirectories, no
 * recursion). A missing directory is an error, like a missing fixture file.
 */
export function listFixtures(relDir: string): string[] {
  return readdirSync(confine(FIXTURES_ROOT, relDir), { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort();
}
