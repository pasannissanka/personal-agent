// Stop. Re-checks the changed files; blocks the stop (exit 2) on a violation so Claude fixes it.
// Never blocks twice in a row (stop_hook_active), and fails open on its own errors.
import { block, loadGuard, readInput, repoRoot } from "./lib.mjs";

let findings = [];
try {
  const input = await readInput();
  if (!input.stop_hook_active) {
    const { stopCheck } = await loadGuard();
    findings = stopCheck(repoRoot());
  }
} catch (e) {
  process.stderr.write(`repo-guard stop-check skipped (${e?.message ?? e}); run \`pnpm guard\`.\n`);
}
if (findings.length > 0) {
  const lines = findings.slice(0, 20).map((f) => {
    const where = f.file ? `${f.file}${f.line ? `:${f.line}` : ""}: ` : "";
    const cids = f.cids?.length ? ` [${f.cids.join(", ")}]` : "";
    return `- ${where}${f.message}${cids}`;
  });
  if (findings.length > 20)
    lines.push(`- ... and ${findings.length - 20} more (run \`pnpm guard\`)`);
  block(
    `repo-guard found problems in the changed files. Fix them, then run /verify:\n${lines.join("\n")}`,
  );
}
