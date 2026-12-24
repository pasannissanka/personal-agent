// The commands behind `pnpm eval:replay` and `pnpm eval:record`. Runs with Bun, because `@hn/llm` needs a bundler or Bun.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { validate } from "@hn/validate";
import { liveBudget } from "./live";
import { type Routing, record, type Subjects } from "./record";
import { type Report, replay } from "./replay";
import { loadSuites } from "./suites";
import { parseThresholds } from "./thresholds";

const ROOT = join(import.meta.dirname, "..");
const json = (path: string): unknown => JSON.parse(readFileSync(join(ROOT, path), "utf8"));

/** The code that runs a suite's cases. Each suite's owner adds its own. */
const SUBJECTS: Subjects = {};

/** The host's own file, so that evals use the models that the node uses (ADR-0025). */
function routing(): Routing {
  const result = validate("model-routing", json("../apps/host/config/model-routing.default.json"));
  if (!result.ok) throw new Error("the model routing file is not valid");
  return result.value as Routing;
}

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

function replayAll(): Promise<Report> {
  return replay(loadSuites(ROOT), parseThresholds(json("thresholds.json")).thresholds, {
    subjects: SUBJECTS,
    routing: routing(),
    read: (suite, file) => json(join("cassettes", suite, file)),
  });
}

const command = process.argv[2];
if (command !== "replay" && command !== "record") throw new Error("usage: main.ts replay|record");
const { status, lines } = await (command === "replay" ? replayAll() : recordAll());
console.log([...lines, `eval ${command}: ${status}`].join("\n"));
process.exitCode = status === "pass" ? 0 : 1;
