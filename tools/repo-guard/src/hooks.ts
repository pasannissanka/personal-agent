// Pure functions behind .claude/hooks/*.mjs. Hooks are UX; CI (`pnpm guard`) is the authority.
import { isAbsolute, relative, resolve } from "node:path";
import { checkAgentsSync } from "./checks/agents-sync.ts";
import { checkGeneratedFiles } from "./checks/generated.ts";
import { checkHostDeps, HOST_ALLOWLIST, HOST_PKG, parseAllowlist } from "./checks/host-deps.ts";
import { GLOSSARY, NAMES_EXEMPT, parseRetired, scanText } from "./checks/names.ts";
import { changedFiles, git, isGitRepo, lineCount, readText } from "./fsutil.ts";
import { matchAny, matchGlob, toPosix } from "./glob.ts";
import { frontMatter } from "./markdown.ts";
import { generatedRule, humanOnlyRule, loadSensitive, sensitiveMatches } from "./policy.ts";
import type { Finding } from "./types.ts";

export interface Decision {
  decision: "allow" | "ask" | "deny";
  reason: string;
}

const ALLOW: Decision = { decision: "allow", reason: "" };

/** Repo-relative POSIX path, or undefined when the path is outside the repo. */
export function repoPath(root: string, file: string): string | undefined {
  const abs = isAbsolute(file) ? file : resolve(root, file);
  const rel = toPosix(relative(root, abs));
  if (rel === "" || rel.startsWith("../") || rel === ".." || isAbsolute(rel)) return undefined;
  return rel;
}

// ---------------------------------------------------------------- PreToolUse: file edits

export function guardPath(root: string, file: string): Decision {
  const rel = repoPath(root, file);
  if (rel === undefined) return ALLOW;
  const human = humanOnlyRule(rel);
  if (human) return { decision: "deny", reason: `${rel} is a guardrail file: ${human.remedy}.` };
  const gen = generatedRule(rel);
  if (gen) {
    const cids = gen.cids.length ? ` (${gen.cids.join(", ")})` : "";
    return {
      decision: "deny",
      reason: `${rel} is generated${cids}. Do not edit it by hand: ${gen.remedy}.`,
    };
  }
  const reasons: string[] = [];
  if (/^docs\/adr\/\d{4}-.+\.md$/.test(rel) && !rel.startsWith("docs/adr/0000-")) {
    const text = readText(root, rel);
    const status = text
      ? (frontMatter(text).status ?? /status\W+\s*(\w+)/i.exec(text)?.[1] ?? "")
      : "";
    if (/^accepted/i.test(status)) {
      reasons.push(
        "Accepted ADRs are immutable: write a new ADR that supersedes it (only the status line may change)",
      );
    }
  }
  const sensitive = loadSensitive(root);
  if (sensitive) {
    const hits = sensitiveMatches(sensitive, rel);
    if (hits.length > 0) {
      const cids = [...new Set(hits.flatMap((h) => h.cids))];
      reasons.push(
        `${rel} is a sensitive path${cids.length ? ` (${cids.join(", ")})` : ""}: the PR needs a "### Security review" block and a reviewer subagent pass (see CONSTRAINTS.md)`,
      );
    }
  }
  return reasons.length ? { decision: "ask", reason: reasons.join(". ") } : ALLOW;
}

// ---------------------------------------------------------------- PreToolUse: Bash

const deny = (reason: string): Decision => ({ decision: "deny", reason });

function subcommands(cmd: string): string[] {
  return cmd
    .split(/&&|\|\||;|\||\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function tokens(sub: string): string[] {
  return (sub.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map((t) => t.replace(/^["']|["']$/g, ""));
}

/** Paths a command would write, remove or move (best effort). */
export function writeTargets(cmd: string): string[] {
  const out: string[] = [];
  for (const m of cmd.matchAll(/(?:^|[^0-9&>])>{1,2}\s*([^\s;&|<>]+)/g)) out.push(m[1] as string);
  for (const sub of subcommands(cmd)) {
    const t = tokens(sub);
    const bin = (t[0] ?? "").replace(/^.*\//, "");
    const args = t.slice(1).filter((a) => !a.startsWith("-"));
    if (
      [
        "rm",
        "rmdir",
        "mv",
        "cp",
        "install",
        "ln",
        "truncate",
        "tee",
        "touch",
        "unlink",
        "chmod",
      ].includes(bin)
    )
      out.push(...args);
    else if (bin === "git" && ["mv", "rm"].includes(t[1] ?? "")) out.push(...args.slice(1));
    else if ((bin === "sed" || bin === "perl") && t.some((a) => /^-[a-zA-Z]*i/.test(a)))
      out.push(...args.slice(1));
    else if (bin === "dd") out.push(...t.filter((a) => a.startsWith("of=")).map((a) => a.slice(3)));
  }
  return out.filter((p) => p && !/^\/dev\//.test(p) && !p.startsWith("&"));
}

function hostAddBlocked(root: string, cmd: string): Decision | undefined {
  for (const sub of subcommands(cmd)) {
    if (!/\bpnpm\b/.test(sub) || !/\b(add|install|i)\b/.test(sub)) continue;
    const targetsHost =
      /(--filter[= ]|-F\s*)['"]?(@hn\/host|host|\.?\/?apps\/host)\b/.test(sub) ||
      /(-C|--dir)[= ]['"]?\.?\/?apps\/host\b/.test(sub) ||
      /\bcd\s+\.?\/?apps\/host\b/.test(cmd);
    if (!targetsHost) continue;
    const t = tokens(sub);
    const verb = t.findIndex((x) => x === "add" || x === "install" || x === "i");
    const pkgs = t
      .slice(verb + 1)
      .filter(
        (a, i, arr) => !a.startsWith("-") && !/^(-F|--filter|-C|--dir)$/.test(arr[i - 1] ?? ""),
      )
      .map((a) => a.replace(/(?<=.)@[^@/]*$/, ""));
    if (pkgs.length === 0) continue;
    const allow = parseAllowlist(JSON.parse(readText(root, HOST_ALLOWLIST) ?? "{}"));
    const missing = pkgs.filter((p) => !allow.has(p));
    if (missing.length > 0) {
      return deny(
        `Adding ${missing.join(", ")} to apps/host needs an entry in ${HOST_ALLOWLIST} first (C-05; sensitive path, asks for approval; reason + ADR).`,
      );
    }
  }
  return undefined;
}

export function guardBash(root: string, command: string): Decision {
  const cmd = command.trim();
  if (/--no-verify\b/.test(cmd) || /\bgit\s+commit\b[^;&|]*\s-n\b/.test(cmd)) {
    return deny(
      "Skipping git hooks is not allowed. Fix what the hook reports; CI runs the same checks.",
    );
  }
  if (/core\.hookspath|\bLEFTHOOK=0\b|\blefthook\s+uninstall\b/i.test(cmd)) {
    return deny("Disabling lefthook is not allowed.");
  }
  if (/\bgit\s+push\b/.test(cmd)) {
    if (/\s(--force(?!-with-lease)\b|-f\b)|\s\+[\w/.-]+/.test(cmd))
      return deny("Force push is not allowed; open a new commit or ask the human.");
    if (/\bgit\s+push\b[^;&|]*(\s|:)(main|master)\b/.test(cmd))
      return deny("Agents never push to main; push a task branch and open a PR.");
  }
  if (
    /\b(curl|wget|iwr|irm|Invoke-WebRequest|Invoke-RestMethod)\b[^;&]*\|\s*(sudo\s+)?(sh|bash|zsh|dash|ksh|iex|node|python3?)\b/i.test(
      cmd,
    )
  ) {
    return deny("Piping a download into a shell is not allowed (C-25).");
  }
  if (
    /\b(npm|pnpm|yarn|bun)\s+publish\b|\bcargo\s+publish\b|\bgh\s+release\s+(create|upload|edit|delete)\b|\bgh\s+secret\b/.test(
      cmd,
    )
  ) {
    return deny(
      "Publishing, releases and secrets are human-only (release.yml, environment: release).",
    );
  }
  if (/(^|[;&|]\s*)sudo\b/.test(cmd)) return deny("sudo is not allowed.");
  if (/\brm\s+(-[a-zA-Z]*[rf][a-zA-Z]*\s+)+(\/|~|\$HOME|\.\.)(\s|\/?$|\/\s)/.test(cmd)) {
    return deny("Recursive delete outside the repo is not allowed.");
  }
  const hostAdd = hostAddBlocked(root, cmd);
  if (hostAdd) return hostAdd;
  const sensitive = loadSensitive(root) ?? [];
  for (const target of writeTargets(cmd)) {
    const rel = repoPath(root, target);
    if (rel === undefined) {
      if (isAbsolute(target) && !target.startsWith("/tmp")) continue;
      continue;
    }
    const gen = generatedRule(rel) ?? humanOnlyRule(rel);
    if (gen) return deny(`Shell write to ${rel} is blocked: ${gen.remedy}.`);
    if (
      sensitiveMatches(sensitive, rel).length > 0 ||
      matchGlob(".github/sensitive-paths.txt", rel)
    ) {
      return deny(
        `Shell write to sensitive path ${rel} is blocked; use the Edit/Write tool so the approval prompt appears.`,
      );
    }
  }
  return ALLOW;
}

// ---------------------------------------------------------------- PostToolUse: advice

const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/;

export function scanTestMarkers(file: string, text: string): Finding[] {
  if (!TEST_FILE.test(file)) return [];
  const f: Finding[] = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((line, i) => {
    if (/\b(it|test|describe|suite|bench)\.only\s*\(|\bfit\s*\(|\bfdescribe\s*\(/.test(line)) {
      f.push({ file, line: i + 1, message: "focused test (.only) must not be committed" });
    }
    if (/\b(it|test|describe|suite)\.(skip|todo)\s*\(|\bx(it|describe)\s*\(/.test(line)) {
      const ctx = `${lines[i - 1] ?? ""} ${line}`;
      if (!/skip:\s*#\d+/.test(ctx))
        f.push({ file, line: i + 1, message: "skipped test needs a `// skip: #<issue>` comment" });
    }
  });
  return f;
}

function retiredScan(root: string, rel: string, text: string): Finding[] {
  if (matchAny(NAMES_EXEMPT, rel)) return [];
  const glossary = readText(root, GLOSSARY);
  if (!glossary) return [];
  try {
    return scanText(rel, text, parseRetired(glossary));
  } catch {
    return [];
  }
}

export function postEditAdvice(root: string, file: string): string[] {
  const rel = repoPath(root, file);
  if (rel === undefined) return [];
  const out: string[] = [];
  const text = readText(root, rel) ?? "";
  if (matchGlob("packages/spec-schema/**", rel))
    out.push(
      "Spec source changed: follow /spec-change (pnpm specs:gen, valid+invalid fixtures, compat check, version bump).",
    );
  if (matchGlob("packs/core/**", rel))
    out.push(
      "Prompt surface changed (C-27): follow /prompt-change (version bump, CHANGELOG, cassettes).",
    );
  const sensitive = sensitiveMatches(loadSensitive(root) ?? [], rel);
  if (sensitive.length > 0) {
    const cids = [...new Set(sensitive.flatMap((s) => s.cids))].join(", ");
    out.push(
      `Sensitive path (${cids || "see .github/sensitive-paths.txt"}): run the sandbox-reviewer or boundary-reviewer subagent and fill the PR's "### Security review" block.`,
    );
  }
  if (/(^|\/)AGENTS\.md$/.test(rel)) {
    const max = rel === "AGENTS.md" ? 200 : 40;
    if (lineCount(text) > max) out.push(`${rel} has ${lineCount(text)} lines (max ${max}).`);
  }
  if (rel === HOST_PKG || rel === HOST_ALLOWLIST) {
    for (const f of checkHostDeps({ root }).findings) out.push(`host-deps: ${f.message}`);
  }
  for (const f of [...scanTestMarkers(rel, text), ...retiredScan(root, rel, text)])
    out.push(`${rel}:${f.line ?? ""} ${f.message}`);
  return out;
}

// ---------------------------------------------------------------- Stop

export function stopCheck(root: string): Finding[] {
  if (!isGitRepo(root)) return [];
  const files = changedFiles(root);
  if (files.length === 0) return [];
  const findings: Finding[] = [...checkGeneratedFiles(files)];
  for (const rel of files) {
    const text = readText(root, rel);
    if (text === undefined) continue;
    findings.push(...scanTestMarkers(rel, text), ...retiredScan(root, rel, text));
  }
  if (
    files.some(
      (f) =>
        /(^|\/)(AGENTS|CLAUDE|README)\.md$/.test(f) ||
        /^(apps|packages|crates|tools|packs)\/[^/]+\/package\.json$/.test(f),
    )
  ) {
    findings.push(...checkAgentsSync({ root }).findings);
  }
  if (files.includes(HOST_PKG) || files.includes(HOST_ALLOWLIST))
    findings.push(...checkHostDeps({ root }).findings);
  return findings;
}

// ---------------------------------------------------------------- SessionStart

export function taskFromBranch(branch: string): string | undefined {
  const m = /^ws(\d{2})\/p(\d)-(\d{2})\b/i.exec(branch);
  return m ? `WS${m[1]}-P${m[2]}-${m[3]}` : undefined;
}

export function currentPhase(statusMd: string): string | undefined {
  const fm = frontMatter(statusMd);
  const fromFm = fm.current_phase ?? fm.phase ?? fm.current;
  if (fromFm && /P\d/.test(fromFm)) return /P\d/.exec(fromFm)?.[0];
  for (const line of statusMd.split(/\r?\n/)) {
    if (/\b(current|active)\b/i.test(line)) {
      const m = /\bP\d\b/.exec(line);
      if (m) return m[0];
    }
  }
  return undefined;
}

export function sessionSummary(root: string): string {
  const lines: string[] = [];
  if (isGitRepo(root)) {
    const branch = git(root, ["rev-parse", "--abbrev-ref", "HEAD"]).out.trim();
    const task = taskFromBranch(branch);
    lines.push(
      `Branch: ${branch || "(none)"}${task ? ` -> task ${task} (docs/workstreams/${task.slice(0, 4)}-*.md)` : ""}`,
    );
    const dirty = changedFiles(root).length;
    if (dirty > 0) lines.push(`Working tree: ${dirty} changed file(s).`);
    if (branch === "main" || branch === "master")
      lines.push(
        "On main: create a task branch (wsNN/pN-kk-slug) before editing; see /workstream-task.",
      );
  } else {
    lines.push("Not a git repository yet (run `git init`).");
  }
  const status = readText(root, "docs/plan/STATUS.md");
  const phase = status ? currentPhase(status) : undefined;
  if (phase) lines.push(`Current phase: ${phase} (docs/plan/STATUS.md).`);
  lines.push("Done means /verify is green (pnpm verify). Hooks are hints; CI decides.");
  return lines.join("\n");
}
