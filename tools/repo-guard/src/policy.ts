// Path policy shared by hooks, lefthook and CI.
// GENERATED: written only by a command; direct edits are blocked (C-18 and friends).
// HUMAN_ONLY: the guardrails themselves; agents must not weaken them.
// Sensitive paths come from .github/sensitive-paths.txt (Warden owns that file).
import { exists, readText } from "./fsutil.ts";
import { matchGlob } from "./glob.ts";

export interface PathRule {
  glob: string;
  /** Globs that carve exceptions out of `glob`. */
  except?: string[];
  /** What to run instead of editing by hand. */
  remedy: string;
  cids: string[];
}

export const GENERATED: readonly PathRule[] = [
  {
    glob: "specs/dist/**",
    except: ["specs/dist/.gitkeep"],
    remedy: "edit packages/spec-schema, then run `pnpm specs:gen` (see /spec-change)",
    cids: ["C-18"],
  },
  {
    glob: "crates/hn-specs/src/generated/**",
    remedy: "edit packages/spec-schema, then run `pnpm specs:gen`",
    cids: ["C-18"],
  },
  {
    glob: "evals/cassettes/**",
    except: ["evals/cassettes/synthetic/**"],
    remedy:
      "the maintainer re-records with `pnpm eval:record` (see docs/guides/change-a-prompt.md)",
    cids: ["C-27"],
  },
  {
    glob: "**/__golden__/**",
    remedy: "regenerate goldens with the package's update command and explain the diff in the PR",
    cids: [],
  },
  {
    glob: "**/__snapshots__/**",
    remedy:
      "regenerate snapshots with the runner's update flag (`vitest -u`) and explain the diff in the PR",
    cids: [],
  },
  {
    glob: "pnpm-lock.yaml",
    remedy: "change dependencies with `pnpm add`/`pnpm remove` (asks first)",
    cids: ["C-25"],
  },
  {
    glob: "Cargo.lock",
    remedy: "change crates with `cargo add`/`cargo update` (asks first)",
    cids: ["C-25"],
  },
  {
    glob: ".github/CODEOWNERS",
    remedy:
      "edit .github/sensitive-paths.txt, then run `node tools/repo-guard/src/main.ts codeowners --write`",
    cids: [],
  },
  {
    glob: "docs/adr/README.md",
    remedy: "run `node tools/repo-guard/src/main.ts adr-index --write`",
    cids: [],
  },
];

export const HUMAN_ONLY: readonly PathRule[] = [
  {
    glob: ".claude/settings.json",
    remedy:
      "guardrail config is edited by a human; put personal overrides in .claude/settings.local.json",
    cids: [],
  },
  {
    glob: ".claude/hooks/**",
    remedy: "hooks are edited by a human; change behaviour in tools/repo-guard (reviewed) instead",
    cids: [],
  },
];

function hit(rule: PathRule, path: string): boolean {
  return matchGlob(rule.glob, path) && !(rule.except ?? []).some((e) => matchGlob(e, path));
}

export function generatedRule(path: string): PathRule | undefined {
  return GENERATED.find((r) => hit(r, path));
}

export function humanOnlyRule(path: string): PathRule | undefined {
  return HUMAN_ONLY.find((r) => hit(r, path));
}

export interface SensitiveEntry {
  glob: string;
  cids: string[];
  line: number;
}

export const SENSITIVE_FILE = ".github/sensitive-paths.txt";

/**
 * Parse .github/sensitive-paths.txt. Tolerant format: one glob per line (first
 * whitespace-separated token); any `C-NN` on the rest of the line (including a
 * trailing `# comment`) tags the entry. Blank lines and lines starting with `#` are skipped.
 */
export function parseSensitive(text: string): SensitiveEntry[] {
  const out: SensitiveEntry[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith("#")) return;
    const m = /^(\S+)(.*)$/.exec(line);
    if (!m?.[1]) return;
    const glob = m[1].replace(/^-\s*/, "");
    const cids = [...(m[2] ?? "").matchAll(/\bC-\d{2}\b/g)].map((x) => x[0]);
    out.push({ glob, cids: [...new Set(cids)], line: i + 1 });
  });
  return out;
}

export function loadSensitive(root: string): SensitiveEntry[] | undefined {
  if (!exists(root, SENSITIVE_FILE)) return undefined;
  return parseSensitive(readText(root, SENSITIVE_FILE) ?? "");
}

export function sensitiveMatches(
  entries: readonly SensitiveEntry[],
  path: string,
): SensitiveEntry[] {
  return entries.filter((e) => matchGlob(e.glob, path));
}
