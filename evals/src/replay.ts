import { ReplayProvider } from "@hn/llm";
import type { SuiteId, Threshold } from "./index";
import { codeOf, Recorder, type Routing, runCase, type Subject, type Subjects } from "./record";
import { isObject, type Suite } from "./suites";

export interface Report {
  /** `incomplete` is never a pass: the run stopped early or measured nothing that it should have. */
  status: "pass" | "fail" | "incomplete";
  lines: string[];
}

export interface ReplayRun {
  subjects: Subjects;
  /** May be a draft. */
  routing: Routing;
  /** The parsed content of a file under `cassettes/<suite>/`. */
  read: (suite: SuiteId, file: string) => unknown;
}

/** The PR gate over recorded responses. It reads no environment variable and opens no connection (ADR-0026). */
export async function replay(
  suites: Suite[],
  thresholds: Threshold[],
  options: ReplayRun,
): Promise<Report> {
  const lines: string[] = [];
  let hasFailed = false;
  for (const suite of suites) {
    const { id, cases, cassettes } = suite;
    const subject = options.subjects[id];
    // Recorded responses that nobody reads must not look like a passed gate.
    if (cassettes.length > 0 && !subject) {
      hasFailed = true;
      lines.push(`${id}: ${cassettes.length} cassettes, but no scorer reads them`);
      continue;
    }
    const gates = thresholds.filter((t) => t.suite === id && t.gates.includes("pr"));
    const open = gates.length > 0 ? `; not measured: ${gates.map((t) => t.id).join(", ")}` : "";
    const failures = subject ? await failuresOf(suite, subject, options) : [];
    hasFailed ||= failures.length > 0;
    const done = cassettes.length > 0 ? `${cassettes.length} replayed` : "nothing recorded";
    lines.push(`${id}: ${cases.length} cases, ${done}${open}`, ...failures);
  }
  if (suites.every((s) => s.cassettes.length === 0))
    lines.push("nothing was measured, because nothing is recorded");
  return { status: hasFailed ? "fail" : "pass", lines };
}

async function failuresOf(
  { id, cases, cassettes: files }: Suite,
  subject: Subject,
  { routing, read }: ReplayRun,
): Promise<string[]> {
  const failures: string[] = [];
  const fail = (file: string, why: string) => failures.push(`${id}/${file}: ${why}`);
  for (const file of files)
    if (!cases.some((c) => `${c.id}.json` === file)) fail(file, "no case has this name");
  for (const item of cases) {
    const file = `${item.id}.json`;
    // Else a case that fails would pass once its file is deleted.
    if (!files.includes(file)) {
      fail(file, "the case is not recorded");
      continue;
    }
    try {
      const cassettes = read(id, file);
      if (!Array.isArray(cassettes)) {
        fail(file, "not a list of cassettes");
        continue;
      }
      if (!cassettes.every((c) => isObject(c) && c.suite === id && c.caseId === item.id))
        fail(file, "holds a call of another case");
      const open = (used: Routing) => new ReplayProvider({ routing: used, cassettes });
      const calls = new Recorder({
        routing,
        open,
        run: "replay",
        budgetUsd: undefined,
        now: () => new Date(0),
      });
      if (!(await runCase(subject, item, calls))) {
        fail(file, "the case failed");
        continue;
      }
      const made = new Set(calls.cassettes.map((c) => c.key));
      if (made.size === 0) fail(file, "the case made no call");
      const unused = cassettes.filter((c) => !made.has(c.key)).length;
      if (unused > 0) fail(file, `recorded calls that were not made: ${unused}`);
    } catch (error) {
      const code = codeOf(error);
      const isMiss = code === "llm.cassette_miss";
      fail(file, isMiss ? "prompt surface changed; a maintainer runs `pnpm eval:record`" : code);
    }
  }
  return failures;
}
