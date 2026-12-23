// schema-compat <old.schema.json> <new.schema.json>: classifies the changes between two schema files.
// schema-compat check [--base <ref>]: applies the version-bump rule to specs/ since HEAD left <ref> (default
// origin/main); run by `pnpm specs:check`.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type CliResult, checkRevision, type Revision, runCli } from "./index.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const git = (...args: string[]) =>
  execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "ignore"],
  });

/** A revision from the files under specs/ (paths with `/`, relative to the root) and a way to read one. */
function revision(files: readonly string[], read: (path: string) => string): Revision {
  const specs = new Map<string, unknown>();
  const versions = new Map<string, number[]>();
  const migrations: string[] = [];
  for (const file of files) {
    const spec = /^specs\/dist\/([^/]+)\.schema\.json$/.exec(file)?.[1];
    if (spec) specs.set(spec, JSON.parse(read(file)));
    const [, id, n] = /^specs\/fixtures\/([^/]+)\/v(\d+)\//.exec(file) ?? [];
    if (id && n) versions.set(id, [...new Set([...(versions.get(id) ?? []), Number(n)])]);
    if (file.startsWith("specs/migrations/")) migrations.push(file.slice(17));
  }
  const changelog = files.includes("specs/CHANGELOG.md") ? read("specs/CHANGELOG.md") : "";
  return { specs, versions, changelog, migrations };
}

function check(ref: string): CliResult {
  // Same exception as the drift check in `specs:check`: a source archive has no history to compare with.
  if (!existsSync(join(root, ".git")))
    return { code: 0, out: ["schema-compat: not a git repository, skipped"] };
  let commit: string;
  try {
    commit = git("merge-base", ref, "HEAD").trim();
  } catch {
    return { code: 1, out: [`schema-compat: no common commit with ${ref}; run git fetch origin`] };
  }
  const oldFiles = git("ls-tree", "-r", "-z", "--name-only", commit, "--", "specs").split("\0");
  const newFiles = readdirSync(join(root, "specs"), { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name).slice(root.length).replaceAll("\\", "/"));
  return checkRevision(
    revision(oldFiles, (path) => git("show", `${commit}:${path}`)),
    revision(newFiles, (path) => readFileSync(join(root, path), "utf8")),
  );
}

const argv = process.argv.slice(2);
const isCheck = argv[0] === "check" && (argv.length === 1 || (argv[1] === "--base" && argv[2]));
const { code, out } = isCheck
  ? check(argv[2] ?? "origin/main")
  : runCli(argv, (path) => JSON.parse(readFileSync(path, "utf8")));
for (const line of out) (code === 0 ? console.log : console.error)(line);
process.exit(code);
