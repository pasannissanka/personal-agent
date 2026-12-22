// Shared result types. A check never throws for a violation; it returns findings.

export interface Finding {
  /** Repo-relative POSIX path, when the finding is about one file. */
  file?: string;
  /** 1-based line number. */
  line?: number;
  message: string;
  /** Constraint IDs the finding relates to (C-NN). */
  cids?: string[];
}

export interface CheckResult {
  check: string;
  ok: boolean;
  findings: Finding[];
  /** Informational lines (e.g. "stub (P1)", "no changed files"). */
  notes: string[];
  /** Set when the check could not run because an input file does not exist yet. */
  skipped?: string;
  /** Text to print on stdout (codeowners --print). */
  output?: string;
}

export interface CheckContext {
  /** Absolute repo root. */
  root: string;
  /** Explicit file list (repo-relative), for checks that work on changed files. */
  files?: string[];
  /** Git ref to diff against (prompt-guard); default: HEAD against the working tree. */
  base?: string;
  /** Path to a file holding the PR body (sensitive-paths). */
  prBody?: string;
  /** Regenerate instead of check (adr-index). */
  write?: boolean;
  /** CODEOWNERS owner handle. */
  owner?: string;
  /** Treat missing inputs as failures instead of skipping. */
  strict?: boolean;
}

export function result(check: string, findings: Finding[], notes: string[] = []): CheckResult {
  return { check, ok: findings.length === 0, findings, notes };
}

/**
 * A check whose input file does not exist yet passes with "skipped (missing X)",
 * so the repo stays green while it is being bootstrapped. `--strict` (CI from P1) fails instead.
 */
export function missingInput(check: string, ctx: CheckContext, what: string): CheckResult {
  if (ctx.strict) return result(check, [{ file: what, message: `missing ${what} (--strict)` }]);
  return { check, ok: true, findings: [], notes: [], skipped: `missing ${what}` };
}
