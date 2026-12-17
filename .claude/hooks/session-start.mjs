// SessionStart. Prints branch, task card and current phase as context; fails open.
import { emit, loadGuard, readInput, repoRoot } from "./lib.mjs";

try {
  await readInput();
  const { sessionSummary } = await loadGuard();
  emit({
    hookSpecificOutput: {
      hookEventName: "SessionStart",
      additionalContext: sessionSummary(repoRoot()),
    },
  });
} catch (e) {
  process.stderr.write(`repo-guard session-start skipped (${e?.message ?? e})\n`);
}
