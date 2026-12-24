// The commands behind `pnpm eval:replay` and `pnpm eval:record`. Runs with Bun, because `@hn/llm` needs a bundler or Bun.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { liveBudget, runLive } from "./live";
import { type Report, replay } from "./replay";
import { loadSuites } from "./suites";
import { parseThresholds } from "./thresholds";

const ROOT = join(import.meta.dirname, "..");

async function record(): Promise<Report> {
  const budget = liveBudget(process.env);
  if ("refused" in budget) return { status: "fail", lines: [`refused: ${budget.refused}`] };
  // No suite has a live runner before WS11-P1-03, so this is incomplete and calls nothing.
  return runLive([], budget.usd, () => Promise.reject(new Error("no live runner")));
}

function replayAll(): Report {
  const file = readFileSync(join(ROOT, "thresholds.json"), "utf8");
  return replay(loadSuites(ROOT), parseThresholds(JSON.parse(file)).thresholds);
}

const command = process.argv[2];
if (command !== "replay" && command !== "record") throw new Error("usage: main.ts replay|record");
const { status, lines } = command === "replay" ? replayAll() : await record();
console.log([...lines, `eval ${command}: ${status}`].join("\n"));
process.exitCode = status === "pass" ? 0 : 1;
