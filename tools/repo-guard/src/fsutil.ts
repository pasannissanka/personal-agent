// File-system and git helpers. Zero dependencies; works before `git init`.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { toPosix } from "./glob.ts";

const SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  ".turbo",
  "target",
  ".expo",
  ".wrangler",
  "coverage",
  ".pnpm-store",
  "dist",
]);

const BINARY_EXT =
  /\.(png|jpe?g|gif|webp|ico|icns|bmp|pdf|zip|gz|tgz|xz|zst|7z|wasm|woff2?|ttf|otf|eot|mp3|mp4|mov|wav|ogg|db|sqlite|sqlite3|p12|pfx|der|keystore|jks|bin|exe|dll|so|dylib|node)$/i;

const MAX_TEXT_BYTES = 2 * 1024 * 1024;

/** Walk up from `start` to the directory that looks like the repo root. */
export function findRoot(start: string = process.cwd()): string {
  let dir = resolve(start);
  for (;;) {
    if (
      existsSync(join(dir, "pnpm-workspace.yaml")) ||
      existsSync(join(dir, ".git")) ||
      (existsSync(join(dir, "AGENTS.md")) && existsSync(join(dir, "CONSTRAINTS.md")))
    ) {
      return dir;
    }
    const parent = dirname(dir);
    if (parent === dir) return resolve(start);
    dir = parent;
  }
}

export function git(root: string, args: string[]): { ok: boolean; out: string } {
  // A git hook exports GIT_DIR, which would win over `root`.
  const { GIT_DIR: _dir, GIT_WORK_TREE: _tree, ...env } = process.env;
  const r = spawnSync("git", ["-C", root, ...args], {
    encoding: "utf8",
    timeout: 15_000,
    maxBuffer: 64 * 1024 * 1024,
    env,
  });
  return { ok: r.status === 0, out: r.stdout ?? "" };
}

/** Commit where HEAD left `base`; undefined when git cannot resolve the ref or finds no common commit. */
export function mergeBase(root: string, base: string): string | undefined {
  const r = git(root, ["merge-base", base, "HEAD"]);
  return r.ok ? r.out.trim() : undefined;
}

export function isGitRepo(root: string): boolean {
  return git(root, ["rev-parse", "--is-inside-work-tree"]).out.trim() === "true";
}

/** Tracked plus untracked-but-not-ignored files (git), or a filesystem walk before `git init`. */
export function listFiles(root: string): string[] {
  if (isGitRepo(root)) {
    const r = git(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]);
    if (r.ok) {
      return [...new Set(r.out.split("\0").filter(Boolean).map(toPosix))]
        .filter((f) => existsSync(join(root, f)))
        .sort();
    }
  }
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(join(dir, entry.name));
      } else if (entry.isFile()) {
        out.push(toPosix(relative(root, join(dir, entry.name))));
      }
    }
  };
  walk(root);
  return out.sort();
}

/**
 * Files changed relative to a base ref, the index, or the working tree. A moved file is listed at both paths.
 * Throws when git fails: an empty list would read as "nothing changed" and pass every diff check.
 */
export function changedFiles(
  root: string,
  opts: { base?: string; staged?: boolean } = {},
): string[] {
  if (!isGitRepo(root)) return [];
  const list = (...args: string[]): string[] => {
    const r = git(root, args);
    if (!r.ok) throw new Error(`git ${args.join(" ")} failed`);
    return r.out.split("\0").filter(Boolean).map(toPosix);
  };
  const diff = (...args: string[]): string[] =>
    list("diff", "--relative", "--no-renames", "--name-only", "-z", ...args);
  let files: string[];
  if (opts.base !== undefined) files = diff(`${opts.base}...HEAD`);
  else if (opts.staged) files = diff("--cached");
  else {
    const hasCommit = git(root, ["rev-parse", "--verify", "-q", "HEAD"]).ok;
    files = [
      ...(hasCommit ? diff("HEAD") : []),
      ...list("ls-files", "-z", "--others", "--exclude-standard"),
    ];
  }
  return [...new Set(files)].sort();
}

/** Read a UTF-8 text file; returns undefined for missing, binary or oversized files. */
export function readText(root: string, rel: string): string | undefined {
  const abs = join(root, rel);
  if (BINARY_EXT.test(rel)) return undefined;
  let size: number;
  try {
    const st = statSync(abs);
    if (!st.isFile()) return undefined;
    size = st.size;
  } catch {
    return undefined;
  }
  if (size > MAX_TEXT_BYTES) return undefined;
  const buf = readFileSync(abs);
  if (buf.subarray(0, 8192).includes(0)) return undefined;
  return buf.toString("utf8");
}

export function exists(root: string, rel: string): boolean {
  return existsSync(join(root, rel));
}

export function isDir(root: string, rel: string): boolean {
  try {
    return statSync(join(root, rel)).isDirectory();
  } catch {
    return false;
  }
}

export function subdirs(root: string, rel: string): string[] {
  if (!isDir(root, rel)) return [];
  return readdirSync(join(root, rel), { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith(".") && !SKIP_DIRS.has(e.name))
    .map((e) => `${rel}/${e.name}`)
    .sort();
}

/** Line count ignoring one trailing newline. */
export function lineCount(text: string): number {
  if (text === "") return 0;
  const lines = text.split(/\r?\n/);
  if (lines[lines.length - 1] === "") lines.pop();
  return lines.length;
}

/** Read a newline-separated file list (blank lines ignored). */
export function readList(path: string): string[] {
  return readFileSync(path, "utf8")
    .split(/\r?\n/)
    .map((l) => toPosix(l.trim()))
    .filter(Boolean);
}
