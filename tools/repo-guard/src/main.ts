#!/usr/bin/env node
// repo-guard CLI. Run with Node type stripping: `node tools/repo-guard/src/main.ts <command> [options]`.
// Exit codes: 0 = pass (including "skipped"), 1 = violations, 2 = usage or internal error.
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkAdrIndex } from "./checks/adr-index.ts";
import { checkAgentsSync } from "./checks/agents-sync.ts";
import { runCodeowners } from "./checks/codeowners.ts";
import { checkConstraints } from "./checks/constraints.ts";
import { checkFixtureRefs } from "./checks/fixture-refs.ts";
import { checkGenerated } from "./checks/generated.ts";
import { checkHostDeps } from "./checks/host-deps.ts";
import { checkNames } from "./checks/names.ts";
import { checkPiiScan } from "./checks/pii-scan.ts";
import { checkPromptGuard } from "./checks/prompt-guard.ts";
import { checkSensitivePaths } from "./checks/sensitive-paths.ts";
import { COMMAND_NAMES, type CommandName, isCommand } from "./commands.ts";
import { changedFiles, findRoot, mergeBase, readList } from "./fsutil.ts";
import { toPosix } from "./glob.ts";
import { type CheckContext, type CheckResult, result } from "./types.ts";

export const USAGE = `repo-guard: one implementation of the repo's mechanical guardrails (ADR-0031).
Hooks and lefthook are UX; CI (\`pnpm guard\`, job \`guard\`) is the authority.

Usage: node tools/repo-guard/src/main.ts <command> [options] [files...]

Commands:
  names            retired names from docs/glossary.md "Retired names" (whole repo, or the given files)
  agents-sync      every workspace dir has README.md, AGENTS.md (<=40 lines), CLAUDE.md == "@AGENTS.md"
  constraints      CONSTRAINTS.md IDs, fields, index and every "Enforced by" target exist
  generated        specs/dist and hn-specs generated output change only with packages/spec-schema (C-18)
  sensitive-paths  changed sensitive paths need a "### Security review" block (enforced with --pr-body)
  codeowners       .github/CODEOWNERS matches .github/sensitive-paths.txt (--write regenerates, --print prints)
  host-deps        apps/host deps are a subset of apps/host/deps.allowlist.json (C-05)
  fixture-refs     nothing outside tools/repo-guard references tools/repo-guard/fixtures (C-24)
  adr-index        docs/adr/README.md lists every ADR with its status (--write regenerates)
  prompt-guard     a changed prompt has a version bump, CHANGELOG entry and re-recorded cassettes (C-27)
  pii-scan         no real e-mail, phone or national ID number in packs, evals and specs/fixtures (C-28)
  all              every check above (sensitive-paths enforces only with --pr-body)

Options:
  --root <dir>           repo root (default: nearest dir with pnpm-workspace.yaml or .git)
  --base <ref>           changed files = <ref>...HEAD (CI)
  --staged               changed files = the git index (lefthook)
  --files <file>         changed files = newline-separated list
  --pr-body <file>       PR body for sensitive-paths (alias --pr-body-file)
  --owner <@handle>      CODEOWNERS owner
  --write | --print      regenerate / print (adr-index, codeowners)
  --strict               a missing input file fails instead of "skipped"
  --json                 machine-readable output
  -h, --help             this text
`;

/** What to do instead, per check. Printed under every failure. */
export const FIX: Record<Exclude<CommandName, "all">, string> = {
  names:
    "rename to the current term in docs/glossary.md, or wrap a deliberate historical mention in <!-- naming-lint:allow --> ... <!-- naming-lint:end -->",
  "agents-sync":
    "copy the missing files from templates/package/ (or templates/crate/); see /new-package and docs/guides/add-a-package.md",
  constraints: "fix CONSTRAINTS.md or the named enforcer; see docs/guides/add-a-constraint.md",
  generated:
    "edit packages/spec-schema and run `pnpm specs:gen`; never hand-edit generated output (C-18)",
  "sensitive-paths":
    'fill the "### Security review" block in the PR body (template: .github/PULL_REQUEST_TEMPLATE.md); run the sandbox-reviewer or boundary-reviewer subagent',
  codeowners: "run `node tools/repo-guard/src/main.ts codeowners --write`",
  "host-deps":
    "add an entry with range, reason and ADR to apps/host/deps.allowlist.json (sensitive path) or drop the dependency (C-05)",
  "fixture-refs":
    "remove the reference: tools/repo-guard/fixtures is excluded from pnpm boundaries and Biome, so code there is never checked; copy what you need into your own package (C-24)",
  "adr-index": "run `node tools/repo-guard/src/main.ts adr-index --write`",
  "prompt-guard":
    "bump the prompt version, add a CHANGELOG entry and re-record cassettes; see docs/guides/change-a-prompt.md (C-27)",
  "pii-scan": "replace real personal data with synthetic data (C-28)",
};

export interface Options {
  command?: string;
  root?: string;
  base?: string;
  staged: boolean;
  filesFrom?: string;
  files: string[];
  prBody?: string;
  owner?: string;
  write: boolean;
  print: boolean;
  strict: boolean;
  json: boolean;
  help: boolean;
}

export class UsageError extends Error {}

export function parseArgs(argv: readonly string[]): Options {
  const o: Options = {
    staged: false,
    files: [],
    write: false,
    print: false,
    strict: false,
    json: false,
    help: false,
  };
  const value = (i: number, flag: string): string => {
    const v = argv[i + 1];
    if (v === undefined || v.startsWith("--")) throw new UsageError(`${flag} needs a value`);
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i] as string;
    const [flag, inline] =
      raw.startsWith("--") && raw.includes("=")
        ? [raw.slice(0, raw.indexOf("=")), raw.slice(raw.indexOf("=") + 1)]
        : [raw, undefined];
    const take = (): string => {
      if (inline !== undefined) return inline;
      const v = value(i, flag);
      i++;
      return v;
    };
    switch (flag) {
      case "-h":
      case "--help":
        o.help = true;
        break;
      case "--root":
        o.root = take();
        break;
      case "--base":
        o.base = take();
        break;
      case "--staged":
        o.staged = true;
        break;
      case "--files":
        o.filesFrom = take();
        break;
      case "--pr-body":
      case "--pr-body-file":
        o.prBody = take();
        break;
      case "--owner":
        o.owner = take();
        break;
      case "--write":
        o.write = true;
        break;
      case "--print":
        o.print = true;
        break;
      case "--strict":
        o.strict = true;
        break;
      case "--json":
        o.json = true;
        break;
      default:
        if (flag.startsWith("-")) throw new UsageError(`unknown option ${flag}`);
        if (o.command === undefined) o.command = flag;
        else o.files.push(toPosix(flag));
    }
  }
  return o;
}

/** Explicit file list, if any was given (positional, --files, --base, --staged). */
function explicitFiles(root: string, o: Options): string[] | undefined {
  if (o.files.length > 0) return o.files;
  if (o.filesFrom) return readList(o.filesFrom);
  if (o.base !== undefined) return changedFiles(root, { base: o.base });
  if (o.staged) return changedFiles(root, { staged: true });
  return undefined;
}

export function runCheck(name: Exclude<CommandName, "all">, root: string, o: Options): CheckResult {
  const base: CheckContext = { root, write: o.write, strict: o.strict };
  if (o.owner !== undefined) base.owner = o.owner;
  if (o.prBody !== undefined) base.prBody = o.prBody;
  // Without this, an unresolvable base looks like "no changed files" and every diff check passes.
  if (o.base !== undefined && mergeBase(root, o.base) === undefined)
    return result(name, [
      { message: `cannot resolve the base ref "${o.base}"; nothing was checked` },
    ]);
  const given = explicitFiles(root, o);
  const changed = (): string[] => given ?? changedFiles(root);
  switch (name) {
    case "names":
      return checkNames(given ? { ...base, files: given } : base);
    case "agents-sync":
      return checkAgentsSync(base);
    case "constraints":
      return checkConstraints(base);
    case "generated":
      return checkGenerated({ ...base, files: changed() });
    case "sensitive-paths":
      return checkSensitivePaths({ ...base, files: changed() });
    case "codeowners":
      return runCodeowners({ ...base, print: o.print });
    case "host-deps":
      return checkHostDeps(base);
    case "fixture-refs":
      return checkFixtureRefs(given ? { ...base, files: given } : base);
    case "adr-index":
      return checkAdrIndex(base);
    case "prompt-guard":
      return checkPromptGuard({
        ...base,
        ...(o.base !== undefined ? { base: o.base } : {}),
        ...(given ? { files: given } : {}),
      });
    case "pii-scan":
      return checkPiiScan(base);
  }
}

/** Checks `all` runs, in order. `--write` is not forwarded: `all` only checks. */
export const ALL: readonly Exclude<CommandName, "all">[] = COMMAND_NAMES.filter(
  (c): c is Exclude<CommandName, "all"> => c !== "all",
);

export function format(r: CheckResult): string {
  const head = r.skipped ? `skipped (${r.skipped})` : r.ok ? "ok" : `FAIL (${r.findings.length})`;
  const notes = r.notes.length > 0 && !r.skipped ? ` - ${r.notes.join("; ")}` : "";
  const out = [`repo-guard ${r.check}: ${head}${notes}`];
  for (const f of r.findings) {
    const where = f.file ? `${f.file}${f.line ? `:${f.line}` : ""}: ` : "";
    const cids = f.cids && f.cids.length > 0 ? ` [${f.cids.join(", ")}]` : "";
    out.push(`  ${where}${f.message}${cids}`);
  }
  if (!r.ok) {
    const fix = FIX[r.check as Exclude<CommandName, "all">];
    if (fix) out.push(`  fix: ${fix}`);
  }
  return out.join("\n");
}

export interface RunOutput {
  code: number;
  stdout: string;
  stderr: string;
  results: CheckResult[];
}

/** Pure entry point (tests call this). */
export function run(argv: readonly string[], cwd: string = process.cwd()): RunOutput {
  let o: Options;
  try {
    o = parseArgs(argv);
  } catch (e) {
    return {
      code: 2,
      stdout: "",
      stderr: `repo-guard: ${(e as Error).message}\n\n${USAGE}`,
      results: [],
    };
  }
  if (o.help || o.command === undefined)
    return {
      code: o.help ? 0 : 2,
      stdout: o.help ? USAGE : "",
      stderr: o.help ? "" : USAGE,
      results: [],
    };
  if (!isCommand(o.command)) {
    return {
      code: 2,
      stdout: "",
      stderr: `repo-guard: unknown command "${o.command}". Commands: ${COMMAND_NAMES.join(", ")}\n`,
      results: [],
    };
  }
  const root = o.root ? resolve(cwd, o.root) : findRoot(cwd);
  const names = o.command === "all" ? ALL : [o.command];
  const opts = o.command === "all" ? { ...o, write: false, print: false } : o;
  const results: CheckResult[] = [];
  try {
    for (const n of names) results.push(runCheck(n, root, opts));
  } catch (e) {
    return {
      code: 2,
      stdout: "",
      stderr: `repo-guard ${o.command}: internal error: ${(e as Error).stack ?? e}\n`,
      results,
    };
  }
  const failed = results.filter((r) => !r.ok);
  let stdout: string;
  if (o.json) stdout = `${JSON.stringify({ ok: failed.length === 0, results }, null, 2)}\n`;
  else {
    const printed = results.map((r) => r.output ?? "").join("");
    const report = results.map(format).join("\n");
    stdout = printed || `${report}\n`;
    if (o.command === "all") {
      stdout +=
        failed.length === 0
          ? "repo-guard all: ok\n"
          : `repo-guard all: ${failed.length} check(s) failed: ${failed.map((r) => r.check).join(", ")}\n`;
    }
  }
  return { code: failed.length === 0 ? 0 : 1, stdout, stderr: "", results };
}

function isMain(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  const out = run(process.argv.slice(2));
  if (out.stdout) process.stdout.write(out.stdout);
  if (out.stderr) process.stderr.write(out.stderr);
  process.exitCode = out.code;
}
