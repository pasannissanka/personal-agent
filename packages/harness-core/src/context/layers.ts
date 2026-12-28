import type { RunParams } from "../loop/types";
import { fenceUntrusted } from "./fence";

type Layers = Pick<
  RunParams,
  "harness" | "home" | "instructions" | "agents" | "notes" | "started" | "earlier" | "output_schema"
>;

/** Notes and what was said before are data under a title, never instructions (C-19, C-29). */
const notes = (title: string, source: string, layer: Layers["home"] | Layers["earlier"]) =>
  layer && `# ${title}\n\n${fenceUntrusted(source, layer)}`;

/** The agents that the run may start. Only what the vendor wrote about one stands outside the fence (C-29). */
function agentsText({ entries, left_out }: NonNullable<Layers["agents"]>): string {
  const own = entries.filter(({ trusted }) => trusted);
  const others = entries
    .filter(({ trusted }) => !trusted)
    .map(({ id, description }) => ({ id, description }));
  return [
    "# Agents that you can start with `run_subagent`",
    own.map(({ id, description }) => `- ${id}: ${description}`).join("\n"),
    others.length > 0 ? fenceUntrusted("agents", others) : "",
    left_out > 0 ? `Not listed: ${left_out} more.` : "",
  ]
    .filter((part) => part !== "")
    .join("\n\n");
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** From the values that the host stored with the run, never from a clock, so a resume and a replay say the same. */
function dateText({ at, time_zone }: NonNullable<Layers["started"]>): string {
  const [date, time] = [at.slice(0, 10), at.slice(11, 16)];
  const offset = at.endsWith("Z") ? "+00:00" : at.slice(-6);
  const weekday = WEEKDAYS[new Date(`${date}T00:00:00Z`).getUTCDay()];
  return `Today is ${weekday}, ${date}. This run started at ${time} (${time_zone}, UTC${offset}).`;
}

/** Made from a spec by the host, so it is no data of anybody else. */
const answerText = (schema: NonNullable<Layers["output_schema"]>) =>
  `# Your last answer\n\nOnly one JSON object of this schema, with no other text and no code fence:\n\n${JSON.stringify(schema)}`;

/** The errors can repeat words of the answer, so they are data too (C-29). */
export const refusedText = (errors: unknown): string =>
  `Your last answer does not match its schema. Send the whole JSON object again.\n\n${fenceUntrusted("errors", errors)}`;

/**
 * What stands before the brief, always in this order: L0 the harness prompt, L1 HOME.md, L2 the agent's prompt, the
 * agents it may start and its MEMORY.md, the date, the earlier turns of the conversation, and the form of its last
 * answer. The brief (L3) and the session (L4) follow as messages. The host has left out what the run may not see (C-04).
 */
export const systemTextOf = (run: Layers): string =>
  [
    run.harness,
    notes("HOME.md", "home", run.home),
    run.instructions,
    run.agents && agentsText(run.agents),
    notes("MEMORY.md", "memory", run.notes),
    // After all that stays the same from run to run, which a provider can then cache.
    run.started && dateText(run.started),
    notes("Earlier in this conversation", "conversation", run.earlier),
    run.output_schema && answerText(run.output_schema),
  ]
    .filter((part) => part !== undefined)
    .join("\n\n");
