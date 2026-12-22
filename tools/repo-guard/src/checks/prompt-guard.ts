// `prompt-guard`: the prompt surface is versioned (C-27, ADR-0026).
// Always: every surface file has a version, a core prompt's newest CHANGELOG entry records it, and `model` is a tier.
// On a diff (`--base <ref>`, or uncommitted changes without one): changed content needs a higher version, and any
// added, changed or deleted surface file needs re-recorded cassettes unless it is a draft on both sides.
// Left to review: tool descriptions (specs:check only proves they are generated), prompt text or model IDs in code
// and prompt bodies, whether the cassettes match the changed prompt, eval scores, and the size of the bump.
import { changedFiles, exists, git, listFiles, mergeBase, readText } from "../fsutil.ts";
import { matchAny } from "../glob.ts";
import { frontMatter, section } from "../markdown.ts";
import {
  type CheckContext,
  type CheckResult,
  type Finding,
  missingInput,
  result,
} from "../types.ts";

const CHANGELOG = "packs/core/CHANGELOG.md";
const HOME = "packs/core/HOME.md";
const ROUTING = "apps/host/config/model-routing.default.json";
const CORE = ["packs/core/agents/**/*.md", "packs/core/system/**/*.md", HOME] as const;
export const PROMPT_SURFACE = [...CORE, "specs/fixtures/packs/*/agents/**/*.md", ROUTING] as const;
/** A recorded cassette. `synthetic/` is hand-written, so it proves no re-recording. */
const RECORDING = /^evals\/cassettes\/(?!synthetic\/).+\.jsonl?$/;

const TIERS = ["local", "small", "large", "inherit"];
const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;
const ENTRY = /^- (\d+\.\d+\.\d+) · \d{4}-\d{2}-\d{2} · \S.* · why: \S.* · eval: \S.*$/;

interface Meta {
  version: string;
  status: string;
  model?: string;
}

/** Version, status and tier: from front matter, HOME.md's header comment, or the routing JSON. */
function readMeta(file: string, text: string): Meta {
  if (file === ROUTING) {
    let json: { version?: unknown; status?: unknown } | null;
    try {
      json = JSON.parse(text) as typeof json;
    } catch {
      json = null; // reported as a missing version
    }
    const value = (v: unknown): string => (typeof v === "string" ? v : "");
    return { version: value(json?.version), status: value(json?.status) };
  }
  if (file === HOME) {
    const header = /^\s*<!--([\s\S]*?)-->/.exec(text)?.[1] ?? "";
    const value = (re: RegExp): string => re.exec(header)?.[1] ?? "";
    return { version: value(/\bversion:\s*(\S+)/), status: value(/\bstatus:\s*(\S+)/) };
  }
  const fm = frontMatter(text);
  const value = (key: string): string =>
    (fm[key] ?? "").replace(/(?:^|\s+)#.*$/, "").replace(/^["']|["']$/g, "");
  const meta: Meta = { version: value("version"), status: value("status") };
  if (fm.model !== undefined) meta.model = value("model");
  return meta;
}

/** True when `after` is a higher semver than `before`, or `before` had none. */
function isBump(before: string, after: string): boolean {
  const a = SEMVER.exec(before);
  const b = SEMVER.exec(after);
  if (!a) return true;
  if (!b) return false;
  for (const i of [1, 2, 3]) {
    const d = Number(b[i]) - Number(a[i]);
    if (d !== 0) return d > 0;
  }
  return false;
}

/** What is wrong with the file's newest CHANGELOG entry, if anything. */
function changelogProblem(file: string, version: string, log: string[]): string | undefined {
  const name = file.slice("packs/core/".length);
  const heading = file === HOME ? `${name} (template)` : name;
  const s = section(log, new RegExp(`^${heading.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")}$`));
  if (!s) return `${CHANGELOG} has no "## ${heading}" section`;
  const entry = ENTRY.exec(log.slice(s.start, s.end).find((l) => l.startsWith("- ")) ?? "");
  if (!entry)
    return `its newest ${CHANGELOG} entry is missing or not "- <version> · <date> · <what> · why: <reason> · eval: <result>"`;
  if (entry[1] !== version)
    return `version ${version} is not its newest ${CHANGELOG} entry (${entry[1]})`;
  return undefined;
}

/** The file at `ref`; undefined when it did not exist there. Throws when git fails, so a failure never passes. */
function readAt(root: string, ref: string, file: string): string | undefined {
  const run = (...args: string[]): string => {
    const r = git(root, args);
    if (!r.ok) throw new Error(`git ${args.join(" ")} failed`);
    return r.out;
  };
  return run("ls-tree", "--name-only", ref, "--", file).trim() === ""
    ? undefined
    : run("show", `${ref}:./${file}`);
}

export function checkPromptGuard(ctx: CheckContext): CheckResult {
  const { root, base } = ctx;
  const from = base === undefined ? "HEAD" : mergeBase(root, base);
  if (from === undefined) throw new Error(`cannot resolve the base ref "${base}"`);
  const surface = listFiles(root).filter((f) => matchAny(PROMPT_SURFACE, f));
  const changed = ctx.files ?? changedFiles(root, base === undefined ? {} : { base });
  const touched = changed.filter((f) => matchAny(PROMPT_SURFACE, f));
  const changelog = readText(root, CHANGELOG);
  if (changelog === undefined && ![...surface, ...touched].some((f) => matchAny(CORE, f)))
    return missingInput("prompt-guard", ctx, CHANGELOG);

  const findings: Finding[] = [];
  const add = (file: string, message: string): void => {
    findings.push({ file, message, cids: ["C-27"] });
  };
  const log = (changelog ?? "").split(/\r?\n/);
  for (const file of surface) {
    const { version, model } = readMeta(file, readText(root, file) ?? "");
    if (!SEMVER.test(version)) {
      add(file, "has no semver `version`");
      continue;
    }
    if (model !== undefined && !TIERS.includes(model))
      add(file, `\`model\` must be a tier (${TIERS.join(", ")}), never a model ID`);
    const problem = matchAny(CORE, file) ? changelogProblem(file, version, log) : undefined;
    if (problem) add(file, problem);
  }

  const hasCommit = touched.length > 0 && git(root, ["rev-parse", "--verify", "-q", from]).ok;
  const recorded = changed.some((f) => RECORDING.test(f) && exists(root, f));
  for (const file of touched) {
    const old = hasCommit ? readAt(root, from, file) : undefined;
    const now = exists(root, file) ? (readText(root, file) ?? "") : undefined;
    if (old?.replaceAll("\r\n", "\n") === now?.replaceAll("\r\n", "\n")) continue;
    const before = old === undefined ? undefined : readMeta(file, old);
    const after = now === undefined ? undefined : readMeta(file, now);
    if (before && after && !isBump(before.version, after.version))
      add(file, `changed without a higher \`version\` (${before.version} before)`);
    const draft = [before, after].every((m) => m === undefined || m.status === "draft");
    if (!draft && !recorded)
      add(file, "changed without re-recorded cassettes under evals/cassettes/<suite>/");
  }
  return result("prompt-guard", findings, [
    `${surface.length} prompt-surface files, ${touched.length} changed`,
  ]);
}
