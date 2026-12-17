// Checks named in CONSTRAINTS.md whose real implementation lands in P1 (WS11 with Oracle).
// They pass with a visible note so CI wiring and constraint citations exist from day one.
import { type CheckContext, type CheckResult, result } from "../types.ts";

/** C-27: prompt surface (packs/core/**) changes need a version bump, CHANGELOG entry and re-recorded cassettes. */
export function checkPromptGuard(_ctx: CheckContext): CheckResult {
  return result(
    "prompt-guard",
    [],
    ["stub (P1): passes until WS11 implements the C-27 diff rules"],
  );
}

/** C-28: no real PII in packs/**, evals/**, specs/fixtures/**. */
export function checkPiiScan(_ctx: CheckContext): CheckResult {
  return result("pii-scan", [], ["stub (P1): passes until WS11 implements the C-28 scanners"]);
}
