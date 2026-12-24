// @hn/evals — eval harness for the LLM-facing surface (WS11; ADR-0026; C-27, C-28).
// `main.ts` runs the commands. Scorers and the recorder follow with WS11-P1-03 and the suites' owners.
// Unit tests never call a live model; live providers exist only when HN_EVAL_MODE=live.

export const PACKAGE_NAME = "@hn/evals";

/** Suites under evals/suites/. `skills` is v1.1 (P7). */
export const SUITE_IDS = [
  "routing",
  "pack-architect",
  "proposals",
  "merge",
  "surfaces",
  "reader",
  "retrieval",
  "compaction",
  "skills",
] as const;
export type SuiteId = (typeof SUITE_IDS)[number];

/** Where a threshold is enforced. `pr` runs keyless replay; `nightly` and `release` run live. */
export type Gate = "pr" | "nightly" | "release" | "phase-exit" | "report";

/** plan = Implementation tab; council = adopted chair decision; proposed = calibrate after first baseline. */
export type ThresholdSource = "plan" | "council" | "proposed";

export type ThresholdOp = ">=" | "<=" | "==";

export interface Threshold {
  id: string;
  suite: SuiteId;
  metric: string;
  op: ThresholdOp;
  value: number;
  gates: Gate[];
  source: ThresholdSource;
  note?: string;
}

/** One line of a suite's *.jsonl file. All cases are synthetic (C-28). */
export interface EvalCase<I = unknown, E = unknown> {
  id: string;
  suite: SuiteId;
  synthetic: true;
  tags: string[];
  input: I;
  expect: E;
  notes?: string;
}

/**
 * A recorded model response. Key = sha256(promptHash, toolSchemaHash, modelId, normalized messages),
 * so any prompt-surface change is a replay miss, never a silent pass (C-27).
 * Only files under cassettes/synthetic/ are hand-written, and they carry synthetic: true.
 */
export interface Cassette {
  key: string;
  suite: SuiteId;
  caseId: string;
  promptHash: string;
  toolSchemaHash: string;
  modelId: string;
  tier: "local" | "small" | "large";
  request: unknown;
  response: unknown;
  recordedAt: string;
  synthetic?: true;
}

export function meetsThreshold(t: Pick<Threshold, "op" | "value">, observed: number): boolean {
  switch (t.op) {
    case ">=":
      return observed >= t.value;
    case "<=":
      return observed <= t.value;
    case "==":
      return observed === t.value;
  }
}
