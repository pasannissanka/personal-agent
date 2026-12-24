import { SUITE_IDS, type Threshold } from "./index";
import { isObject } from "./suites";

export interface Thresholds {
  /** The usual value of `EVAL_BUDGET_USD`. It is never used in its place. */
  usualBudgetUsd: number;
  thresholds: Threshold[];
}

const isText = (value: unknown) => typeof value === "string" && value !== "";
const oneOf =
  (...known: readonly string[]) =>
  (value: unknown) =>
    known.includes(value as string);
const isGate = oneOf("pr", "nightly", "release", "phase-exit", "report");

const FIELDS: Record<keyof Threshold, (value: unknown) => boolean> = {
  id: isText,
  suite: oneOf(...SUITE_IDS),
  metric: isText,
  op: oneOf(">=", "<=", "=="),
  value: Number.isFinite,
  gates: (value) => Array.isArray(value) && value.length > 0 && value.every(isGate),
  source: oneOf("plan", "council", "proposed"),
  note: (value) => value === undefined || typeof value === "string",
};

const BUDGET: Record<string, (value: unknown) => boolean> = {
  liveRunCapUsdEnv: oneOf("EVAL_BUDGET_USD"),
  liveRunCapUsdDefault: (value) => Number.isFinite(value) && Number(value) > 0,
  onExhausted: oneOf("incomplete"),
};

/** Checks the parsed `thresholds.json` and throws with the place of the first mistake. */
export function parseThresholds(value: unknown): Thresholds {
  const { budget, thresholds } = isObject(value) ? value : {};
  check("budget", budget, BUDGET);
  if (!Array.isArray(thresholds) || thresholds.length === 0) {
    throw new Error("thresholds: not a list with entries");
  }
  const ids = new Set<string>();
  for (const [index, entry] of thresholds.entries()) {
    const place = `thresholds[${index}]`;
    check(place, entry, FIELDS);
    const unknown = Object.keys(entry).find((key) => !Object.hasOwn(FIELDS, key));
    if (unknown !== undefined) throw new Error(`${place}: unknown field ${unknown}`);
    if (ids.has(entry.id)) throw new Error(`${place}: id ${entry.id} was used before`);
    ids.add(entry.id);
  }
  const { liveRunCapUsdDefault } = budget as { liveRunCapUsdDefault: number };
  return { usualBudgetUsd: liveRunCapUsdDefault, thresholds };
}

function check(
  place: string,
  value: unknown,
  fields: Record<string, (value: unknown) => boolean>,
): void {
  if (!isObject(value)) throw new Error(`${place}: not an object`);
  const wrong = Object.keys(fields).find((key) => !fields[key]?.(value[key]));
  if (wrong !== undefined) throw new Error(`${place}: wrong or missing ${wrong}`);
}
