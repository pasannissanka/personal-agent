import type { EvalCase } from "./index";
import type { Report } from "./replay";

/** What one live case cost, and whether it passed. */
export interface LiveResult {
  usd: number;
  passed: boolean;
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

/** Runs the cases one after the other until they are done or the budget is used up. */
export async function runLive(
  cases: EvalCase[],
  budgetUsd: number,
  run: (item: EvalCase) => Promise<LiveResult>,
): Promise<Report> {
  let spent = 0;
  let started = 0;
  let failed = 0;
  let hasStopped = false;
  for (const item of cases) {
    if (hasStopped || spent >= budgetUsd) break;
    started += 1;
    try {
      const { usd, passed } = await run(item);
      // An amount that makes no sense uses everything up.
      spent = Number.isFinite(usd) && usd >= 0 ? rounded(spent + usd) : budgetUsd;
      if (!passed) failed += 1;
    } catch {
      // The message could hold a key or a response (C-21).
      hasStopped = true;
    }
  }
  const isExhausted = spent >= budgetUsd;
  const lines = [
    `${started} of ${cases.length} cases ran, ${failed} failed, ${spent} of ${budgetUsd} USD spent`,
  ];
  if (isExhausted) lines.push("the budget is used up");
  if (hasStopped) lines.push("a case stopped with an error");
  if (isExhausted || hasStopped || cases.length === 0) return { status: "incomplete", lines };
  return { status: failed > 0 ? "fail" : "pass", lines };
}
