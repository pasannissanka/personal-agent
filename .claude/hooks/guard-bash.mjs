// PreToolUse (Bash). Blocks (exit 2) on a match; fails open on its own errors (CI is the authority).
import { block, loadGuard, readInput, repoRoot } from "./lib.mjs";

let decision;
try {
  const input = await readInput();
  const command = input.tool_input?.command;
  if (typeof command === "string" && command.trim() !== "") {
    const { guardBash } = await loadGuard();
    decision = guardBash(repoRoot(), command);
  }
} catch (e) {
  process.stderr.write(`repo-guard guard-bash skipped (${e?.message ?? e}); CI still checks.\n`);
}
if (decision?.decision === "deny") block(`repo-guard: ${decision.reason}`);
