/**
 * The model of `apps/desktop/src-tauri/tests/path.rs`: `bun plan-my-days.ts <data directory>` sets a node up to use it,
 * and answers until it is killed. It is a script and no real model, so the same question gives the same calls. The
 * times of the plan are not in it: they come from engined. All data is synthetic (C-28).
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { type ChatRequest, localRouting, serveModel } from "@hn/testkit";

const TASKS = ["Water the plants", "Sort the papers", "Wash the bike"];

/** An hour of today, or of a later day. */
function at(hour: number, later = 0): string {
  const day = new Date();
  day.setDate(day.getDate() + later);
  day.setHours(hour, 0, 0, 0);
  return day.toISOString();
}

const textOf = ({ content }: ChatRequest["messages"][number]) =>
  typeof content === "string" ? content : (content ?? []).map(({ text }) => text ?? "").join("");
/** The ids of all records in a result. */
const idsIn = (result = "") =>
  [...result.matchAll(/"id":"([0-9A-HJKMNP-TV-Z]{26})"/g)].flatMap(([, id]) => id ?? []);
/** The JSON of a result, which can stand in a fence. */
const jsonIn = (result = "") => JSON.parse(/^\{.*\}$/m.exec(result)?.[0] ?? "null");

const create = (type: string, fields: object, based_on: string[] = []) => ({
  op: "create",
  type,
  fields,
  reason: "You asked for it.",
  based_on,
});

const RECORDS = () => ({
  summary: "Two shifts and three tasks.",
  changes: [
    ...[
      { title: "Early shift", start: at(9), end: at(15) },
      { title: "Late shift", start: at(14, 1), end: at(22, 1) },
    ].map((shift) =>
      create("calendar_event", { kind: "shift", fixed: true, participants: [], ...shift }),
    ),
    ...TASKS.map((title) =>
      create("task", { kind: "task", title, status: "todo", effort_minutes: 60 }),
    ),
  ],
});

function planner([shifts, tasks, solved]: string[]) {
  if (!shifts) return { tool: "query", args: { type: "calendar_event" } };
  if (!tasks) return { tool: "query", args: { type: "task" } };
  if (!solved) {
    const window = { start: at(8), end: at(22, 1) };
    const records = { tasks: idsIn(tasks).map((id) => ({ id })), fixed: idsIn(shifts) };
    return { tool: "solve", args: { engine: "schedule", ...window, ...records } };
  }
  const { placed } = jsonIn(solved) as { placed: { id: string; start: string; end: string }[] };
  const changes = placed.map(({ id, start, end }) => {
    const ref = { type: "task", id };
    const fields = { block_type: "task", ref, locked: false, reason_codes: [], start, end };
    return create("plan_block", fields, [id]);
  });
  return JSON.stringify({ summary: "All of it fits around the shifts.", changes });
}

function main(asked: string, [first, second]: string[]) {
  if (!asked.includes("Plan my days around my shifts")) {
    return first ? "Your shifts and tasks are saved." : { tool: "propose", args: RECORDS() };
  }
  if (second) return "Your days are planned.";
  if (first) return { tool: "propose", args: jsonIn(first) };
  const brief = `Plan all open tasks from ${at(8)} to ${at(22, 1)}.`;
  return { tool: "run_subagent", args: { agent: "day-planner", brief } };
}

const [, , dataDir] = process.argv;
if (!dataDir) throw new Error("usage: plan-my-days.ts <data directory>");
const { port } = await serveModel({
  next: ({ messages }) => {
    // An earlier question of the conversation can stand before it, with what its tools gave.
    const last = messages.findLastIndex(({ role }) => role === "user");
    const results = messages.slice(last).filter(({ role }) => role === "tool");
    const system = messages.filter(({ role }) => role === "system").map(textOf);
    const isPlanner = system.join("\n").includes("You plan one person's time");
    const asked = messages[last];
    return isPlanner
      ? planner(results.map(textOf))
      : main(asked ? textOf(asked) : "", results.map(textOf));
  },
});
writeFileSync(join(dataDir, "model-routing.json"), JSON.stringify(localRouting()));
// A runner has no keychain.
const settings = { nodeKeyPlace: "file", llamaServerPort: port };
writeFileSync(join(dataDir, "settings.json"), JSON.stringify(settings));
console.log("ready");
