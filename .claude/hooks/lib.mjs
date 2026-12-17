// Shared plumbing for the Claude Code hooks. Hooks are UX; CI (`pnpm guard`) is the authority (ADR-0031).
// Each hook reads the hook JSON from stdin and delegates to tools/repo-guard/src/hooks.ts, which Node
// (>= 22.18) loads directly through type stripping. Behaviour changes go in tools/repo-guard, not here.
import { fileURLToPath } from "node:url";

/** The repo whose guardrails apply: CLAUDE_PROJECT_DIR, else the repo holding this script. */
export function repoRoot() {
  return process.env.CLAUDE_PROJECT_DIR || fileURLToPath(new URL("../..", import.meta.url));
}

export async function readInput() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString("utf8").trim();
  return text ? JSON.parse(text) : {};
}

export async function loadGuard() {
  return import(new URL("../../tools/repo-guard/src/hooks.ts", import.meta.url).href);
}

/** Block with a reason shown to Claude (exit 2 = blocking error for PreToolUse and Stop). */
export function block(message) {
  process.stderr.write(`${message}\n`);
  process.exit(2);
}

export function emit(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}
