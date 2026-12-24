import { ReplayProvider } from "@hn/llm";
import type { SuiteId, Threshold } from "./index";
import { codeOf, type Routing, type Subject, type Subjects } from "./record";
import type { Suite } from "./suites";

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
  for (const file of files) {
    const fail = (why: string) => failures.push(`${id}/${file}: ${why}`);
    const item = cases.find((c) => `${c.id}.json` === file);
    if (!item) {
      fail("no case has this name");
      continue;
    }
    try {
      const cassettes = read(id, file);
      if (!Array.isArray(cassettes)) {
        fail("not a list of cassettes");
        continue;
      }
      const models = new ReplayProvider({ routing, cassettes });
      const passed = await subject(item, models, "replay");
      models.finish();
      if (!passed) fail("the case failed");
    } catch (error) {
      const code = codeOf(error);
      const isMiss = code === "llm.cassette_miss";
      fail(isMiss ? "prompt surface changed; a maintainer runs `pnpm eval:record`" : code);
    }
  }
  return failures;
}
