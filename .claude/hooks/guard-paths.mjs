// PreToolUse (Edit|Write|MultiEdit|NotebookEdit). Fails CLOSED: any error blocks the edit.
// deny -> exit 2 (generated or guardrail file; the message names the regenerate command)
// ask  -> permissionDecision "ask" (sensitive path or Accepted ADR; the reason cites the C-IDs)
import { block, emit, loadGuard, readInput, repoRoot } from "./lib.mjs";

try {
  const input = await readInput();
  const tool = input.tool_input ?? {};
  const file = tool.file_path ?? tool.notebook_path ?? tool.path;
  if (typeof file === "string" && file !== "") {
    const { guardPath } = await loadGuard();
    const d = guardPath(repoRoot(), file);
    if (d.decision === "deny") block(`repo-guard: ${d.reason}`);
    if (d.decision === "ask") {
      emit({
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "ask",
          permissionDecisionReason: `repo-guard: ${d.reason}`,
        },
      });
    }
  }
} catch (e) {
  block(
    `repo-guard guard-paths failed, so the edit is blocked (fail closed; needs Node >= 22.18): ${e?.message ?? e}`,
  );
}
