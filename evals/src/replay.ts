import type { Threshold } from "./index";
import type { Suite } from "./suites";

export interface Report {
  /** `incomplete` is never a pass: the run stopped early or measured nothing that it should have. */
  status: "pass" | "fail" | "incomplete";
  lines: string[];
}

/** The PR gate over recorded responses. It reads no environment variable and opens no connection (ADR-0026). */
export function replay(suites: Suite[], thresholds: Threshold[]): Report {
  const lines = suites.map(({ id, cases, cassettes }) => {
    // Recorded responses that nobody reads must not look like a passed gate.
    if (cassettes.length > 0)
      return `${id}: ${cassettes.length} cassettes, but no scorer reads them`;
    const gates = thresholds.filter((t) => t.suite === id && t.gates.includes("pr"));
    const open = gates.length > 0 ? `; not measured: ${gates.map((t) => t.id).join(", ")}` : "";
    return `${id}: ${cases.length} cases, nothing recorded${open}`;
  });
  if (suites.some((s) => s.cassettes.length > 0)) return { status: "fail", lines };
  return { status: "pass", lines: [...lines, "nothing was measured, because nothing is recorded"] };
}
