// PostToolUse (Edit|Write|MultiEdit). Advice only; never blocks; fails open.
// import { emit, loadGuard, readInput, repoRoot } from "./lib.mjs";

// try {
//   const input = await readInput();
//   const tool = input.tool_input ?? {};
//   const file = tool.file_path ?? tool.notebook_path;
//   if (typeof file === "string" && file !== "") {
//     const { postEditAdvice } = await loadGuard();
//     const advice = postEditAdvice(repoRoot(), file);
//     if (advice.length > 0) {
//       emit({
//         hookSpecificOutput: {
//           hookEventName: "PostToolUse",
//           additionalContext: `repo-guard:\n- ${advice.join("\n- ")}`,
//         },
//       });
//     }
//   }
// } catch (e) {
//   process.stderr.write(`repo-guard post-edit skipped (${e?.message ?? e})\n`);
// }
