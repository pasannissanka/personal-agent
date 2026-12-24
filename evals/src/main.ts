// The commands behind `pnpm eval:replay` and `pnpm eval:record`. Runs with Bun, because `@hn/llm` needs a bundler or Bun.
import { liveBudget } from "./live";
import { record } from "./record";
import type { Report } from "./replay";
import { ROOT, replayAll, routing, SUBJECTS } from "./repository";
import { loadSuites } from "./suites";

async function recordAll(): Promise<Report> {
  const budget = liveBudget(process.env);
  if ("refused" in budget) return { status: "fail", lines: [`refused: ${budget.refused}`] };
  return record({
    root: ROOT,
    suites: loadSuites(ROOT),
    subjects: SUBJECTS,
    routing: routing(),
    // hostd does not start its gateway yet, and evals may not import it (C-24): WS11-P1-04.
    route: undefined,
    budgetUsd: budget.usd,
    now: () => new Date(),
  });
}

const command = process.argv[2];
if (command !== "replay" && command !== "record") throw new Error("usage: main.ts replay|record");
const { status, lines } = await (command === "replay" ? replayAll() : recordAll());
console.log([...lines, `eval ${command}: ${status}`].join("\n"));
process.exitCode = status === "pass" ? 0 : 1;
