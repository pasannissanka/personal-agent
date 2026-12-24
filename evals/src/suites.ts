import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type EvalCase, SUITE_IDS, type SuiteId } from "./index";

export interface Suite {
  id: SuiteId;
  cases: EvalCase[];
  /** Files under `cassettes/<suite>/`. */
  cassettes: string[];
}

/** Rows that the cases of `retrieval` point to. */
const DATA_FILES = ["retrieval/corpus.jsonl", "retrieval/qrels.jsonl"];

export const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const filesIn = (folder: string): string[] =>
  existsSync(folder)
    ? readdirSync(folder)
        .filter((name) => name !== ".gitkeep")
        .sort()
    : [];

/** Reads every suite below the `evals` folder `root`. Throws on a line that is not a valid synthetic case (C-28). */
export function loadSuites(root: string): Suite[] {
  refuseUnknown(join(root, "suites"), SUITE_IDS);
  refuseUnknown(join(root, "cassettes"), [...SUITE_IDS, "synthetic"]);
  // Until a scorer reads the hand-written ones, they must not look checked.
  refuseUnknown(join(root, "cassettes", "synthetic"), []);
  return SUITE_IDS.map((id) => ({
    id,
    cases: casesOf(root, id),
    cassettes: filesIn(join(root, "cassettes", id)),
  }));
}

/** A misspelt or unread name would never run, and nobody would notice. */
function refuseUnknown(folder: string, known: readonly string[]): void {
  const unknown = filesIn(folder).find((name) => !known.includes(name));
  if (unknown !== undefined) throw new Error(`${folder}: nothing reads ${unknown}`);
}

function casesOf(root: string, suite: SuiteId): EvalCase[] {
  const cases = new Map<string, EvalCase>();
  const folder = join(root, "suites", suite);
  for (const name of filesIn(folder)) {
    if (name === "README.md") continue;
    if (!name.endsWith(".jsonl")) throw new Error(`${folder}: nothing reads ${name}`);
    const file = `${suite}/${name}`;
    for (const [index, line] of readFileSync(join(folder, name), "utf8").split("\n").entries()) {
      if (line.trim() === "") continue;
      // Never the text of the line (C-26).
      const refuse = (reason: string) => new Error(`${file} line ${index + 1}: ${reason}`);
      const row = parsed(line);
      if (!isObject(row)) throw refuse("not a JSON object");
      if (DATA_FILES.includes(file)) continue;
      if (!isCase(row, suite)) throw refuse(`not a synthetic case of suite ${suite}`);
      if (cases.has(row.id)) throw refuse("its id was used before");
      cases.set(row.id, row);
    }
  }
  return [...cases.values()];
}

function parsed(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

function isCase(row: object, suite: SuiteId): row is EvalCase {
  const { id, suite: named, synthetic, tags, input, expect } = row as Partial<EvalCase>;
  return (
    typeof id === "string" &&
    // It names a file and is printed.
    /^[\w-]+$/.test(id) &&
    named === suite &&
    synthetic === true &&
    Array.isArray(tags) &&
    tags.every((tag) => typeof tag === "string") &&
    input !== undefined &&
    expect !== undefined
  );
}
