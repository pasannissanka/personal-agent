// The real suites, thresholds and routing file. `main.ts` and the test over the repository use the same ones.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { validate } from "@hn/validate";
import type { Routing, Subjects } from "./record";
import { type Report, replay } from "./replay";
import { loadSuites } from "./suites";
import { parseThresholds } from "./thresholds";

export const ROOT = join(import.meta.dirname, "..");
const json = (path: string): unknown => JSON.parse(readFileSync(join(ROOT, path), "utf8"));

/** The code that runs a suite's cases. Each suite's owner adds its own. */
export const SUBJECTS: Subjects = {};

/** The host's own file, so that evals use the models that the node uses (ADR-0025). */
export function routing(): Routing {
  const result = validate("model-routing", json("../apps/host/config/model-routing.default.json"));
  if (!result.ok) throw new Error("the model routing file is not valid");
  return result.value as Routing;
}

export function replayAll(): Promise<Report> {
  return replay(loadSuites(ROOT), parseThresholds(json("thresholds.json")).thresholds, {
    subjects: SUBJECTS,
    routing: routing(),
    read: (suite, file) => json(join("cassettes", suite, file)),
  });
}
