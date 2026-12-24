import type { EvalCase } from "./index";
import type { Report } from "./replay";

/** What one live case cost, and whether it passed. */
export interface LiveResult {
  usd: number;
  passed: boolean;
  /** Why the case ended early, as an error code. The run ends with it. */
  stopped?: string;
}

/** The budget of a live run in USD, or the reason why there may be none. There is no default. */
export function liveBudget(
  env: Record<string, string | undefined>,
): { usd: number } | { refused: string } {
  if (env.HN_EVAL_MODE !== "live") return { refused: "HN_EVAL_MODE is not live" };
  const given = env.EVAL_BUDGET_USD ?? "";
  const usd = /^\d+(\.\d+)?$/.test(given) ? Number(given) : 0;
  return usd > 0 && Number.isFinite(usd)
    ? { usd }
    : { refused: "EVAL_BUDGET_USD is not set to an amount in USD, such as 6" };
}

/** Ten times 0.1 is 1, not a little less, or a used-up budget would look open. */
const rounded = (usd: number) => Math.round(usd * 1e9) / 1e9;

/** Runs the cases one after the other until they are done or the budget is used up. Each hears what is left of it. */
export async function runLive(
  cases: EvalCase[],
  budgetUsd: number,
  run: (item: EvalCase, leftUsd: number) => Promise<LiveResult>,
): Promise<Report> {
  let spent = 0;
  let started = 0;
  const failed: string[] = [];
  let stop: string | undefined;
  for (const item of cases) {
    if (stop || spent >= budgetUsd) break;
    started += 1;
    try {
      const { usd, passed, stopped } = await run(item, rounded(budgetUsd - spent));
      // An amount that makes no sense uses everything up.
      spent = Number.isFinite(usd) && usd >= 0 ? rounded(spent + usd) : budgetUsd;
      if (stopped) stop = `case ${item.id} stopped: ${stopped}`;
      else if (!passed) failed.push(item.id);
    } catch {
      // The message could hold a key or a response (C-21).
      stop = "a case stopped with an error";
    }
  }
  const isExhausted = spent >= budgetUsd;
  const lines = [
    `${started} of ${cases.length} cases ran, ${failed.length} failed, ${spent} of ${budgetUsd} USD spent`,
  ];
  if (failed.length > 0) lines.push(`failed: ${failed.join(", ")}`);
  if (isExhausted) lines.push("the budget is used up");
  if (stop) lines.push(stop);
  if (isExhausted || stop || cases.length === 0) return { status: "incomplete", lines };
  return { status: failed.length > 0 ? "fail" : "pass", lines };
}
