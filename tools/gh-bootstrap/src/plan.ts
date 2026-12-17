// Pure planning logic: read the repo's machine-readable plan and compute what GitHub should contain.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Yaml } from "./yaml.ts";
import { parseFrontMatter, parseYaml } from "./yaml.ts";

export interface Label {
  name: string;
  color: string;
  description: string;
}
export interface Phase {
  id: string;
  title: string;
  weeks: number;
  gate: string;
}
export interface Milestone {
  title: string;
  description: string;
  dueOn: string | null;
  phaseId: string;
}
export interface Task {
  id: string;
  title: string;
  phase: string;
  workstream: string;
  acceptance: string[];
  labels: string[];
  agentReady: boolean;
  source: string;
}

type Obj = { [k: string]: Yaml };
const isObj = (v: Yaml | undefined): v is Obj =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: Yaml | undefined): string =>
  v === null || v === undefined
    ? ""
    : Array.isArray(v)
      ? v.map((x) => str(x)).join("\n")
      : typeof v === "object"
        ? ""
        : String(v);

export const TASK_MARKER_RE = /<!--\s*hn-task:\s*([A-Za-z0-9._-]+)\s*-->/;
export const taskMarker = (id: string): string => `<!-- hn-task: ${id} -->`;

export function loadLabels(root: string): Label[] {
  const doc = parseYaml(readFileSync(join(root, ".github/labels.yml"), "utf8"));
  const arr = isObj(doc) ? doc.labels : doc;
  if (!Array.isArray(arr)) throw new Error(".github/labels.yml: expected a `labels:` list");
  return arr.map((e, n) => {
    if (!isObj(e) || !e.name) throw new Error(`.github/labels.yml: entry ${n} needs a name`);
    return {
      name: str(e.name),
      color: str(e.color || "ededed")
        .replace(/^#/, "")
        .toLowerCase(),
      description: str(e.description),
    };
  });
}

export function normalizePhaseId(v: Yaml | undefined): string {
  const s = str(v).trim();
  return /^\d+$/.test(s) ? `P${s}` : s.toUpperCase();
}

function gateText(e: Obj): string {
  const demo = isObj(e.milestone) ? str(e.milestone.demo) : "";
  const g = e.exit_gate ?? e.gate ?? e.exit;
  const checks = Array.isArray(g)
    ? g
        .map((x) =>
          isObj(x) ? `- ${str(x.id)}: ${str(x.check)}`.replace(/^- : /, "- ") : `- ${str(x)}`,
        )
        .join("\n")
    : str(g);
  const parts: string[] = [];
  if (demo) parts.push(`Demo: ${demo}`);
  if (checks) parts.push(`Exit gate:\n${checks}`);
  return parts.join("\n\n") || str(e.description);
}

function phasesDoc(root: string): { arr: Yaml[]; buffer: number | undefined } {
  const doc = parseYaml(readFileSync(join(root, "docs/plan/phases.yml"), "utf8"));
  const arr = Array.isArray(doc) ? doc : isObj(doc) ? doc.phases : null;
  if (!Array.isArray(arr)) throw new Error("docs/plan/phases.yml: expected a `phases:` list");
  const b = isObj(doc) && isObj(doc.pace) ? Number(doc.pace.buffer) : Number.NaN;
  return { arr, buffer: Number.isFinite(b) ? b : undefined };
}

/** Schedule buffer recorded in phases.yml (`pace.buffer`), if any. */
export function loadPlanBuffer(root: string): number | undefined {
  return phasesDoc(root).buffer;
}

/** Tolerant reader: top-level list or `phases:`; id, title|name, weeks, exit_gate (list of {id, check}) + milestone.demo. */
export function loadPhases(root: string): Phase[] {
  return phasesDoc(root).arr.map((e, n) => {
    if (!isObj(e)) throw new Error(`docs/plan/phases.yml: phase ${n} is not a map`);
    const id = normalizePhaseId(e.id ?? e.phase);
    if (!id) throw new Error(`docs/plan/phases.yml: phase ${n} needs an id`);
    const weeks = Number(e.weeks ?? e.duration_weeks ?? e.fte_weeks ?? e.effort_weeks ?? 0);
    return {
      id,
      title: str(e.title ?? e.name),
      weeks: Number.isFinite(weeks) ? weeks : 0,
      gate: gateText(e),
    };
  });
}

export function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) throw new Error(`invalid date: ${iso}`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * Calendar days for a phase: weeks of full-time effort, stretched by pace (part = half-time, x2) and buffer.
 * Due dates are cumulative from --start. Without --start, milestones get no due date.
 */
export function buildMilestones(
  phases: Phase[],
  opts: { start?: string | undefined; pace: "full" | "part"; buffer: number },
): Milestone[] {
  let cursor = opts.start;
  const factor = opts.pace === "part" ? 2 : 1;
  return phases.map((p) => {
    let dueOn: string | null = null;
    if (cursor) {
      cursor = addDays(cursor, Math.ceil(p.weeks * 7 * factor * (1 + opts.buffer)));
      dueOn = `${cursor}T00:00:00Z`;
    }
    return { title: `${p.id} ${p.title}`.trim(), description: p.gate, dueOn, phaseId: p.id };
  });
}

export function loadTasks(root: string): Task[] {
  const dir = join(root, "docs/workstreams");
  if (!existsSync(dir)) return [];
  const tasks: Task[] = [];
  for (const f of readdirSync(dir)
    .filter((x) => /^WS\d+.*\.md$/.test(x))
    .sort()) {
    const { data } = parseFrontMatter(readFileSync(join(dir, f), "utf8"));
    const wsFromFile = /^(WS\d+)/.exec(f)?.[1] ?? "";
    const list = data.tasks;
    if (!Array.isArray(list)) continue;
    for (const t of list) {
      if (!isObj(t) || !t.id) throw new Error(`${f}: every task needs an id`);
      const id = str(t.id).trim();
      if (!/^WS\d{2}-P\d+-\d+$/.test(id))
        throw new Error(`${f}: task id "${id}" must look like WS02-P1-03`);
      const acc = t.acceptance ?? t.acceptance_criteria;
      tasks.push({
        id,
        title: str(t.title),
        phase: normalizePhaseId(t.phase ?? /-(P\d+)-/.exec(id)?.[1]),
        workstream: str(data.ws ?? data.id ?? wsFromFile) || wsFromFile,
        acceptance: Array.isArray(acc) ? acc.map((x) => str(x)) : str(acc) ? [str(acc)] : [],
        labels: Array.isArray(t.labels) ? t.labels.map((x) => str(x)) : [],
        agentReady: t.agent_ready === true || t.agent === "ready",
        source: `docs/workstreams/${f}`,
      });
    }
  }
  const seen = new Set<string>();
  for (const t of tasks) {
    if (seen.has(t.id)) throw new Error(`duplicate task id ${t.id}`);
    seen.add(t.id);
  }
  return tasks;
}

export function issueTitle(t: Task): string {
  return `[${t.id}] ${t.title}`;
}

export function issueBody(t: Task): string {
  const acc = t.acceptance.length
    ? t.acceptance.map((a) => `- [ ] ${a}`).join("\n")
    : "_See the task card._";
  return [
    taskMarker(t.id),
    `**Workstream:** ${t.workstream}  \n**Phase:** ${t.phase}  \n**Task card:** \`${t.source}\``,
    "",
    "### Acceptance criteria",
    acc,
    "",
    "Definition of done: `pnpm verify` green; see `AGENTS.md` and `docs/guides/work-a-task.md`.",
    "",
  ].join("\n");
}

export function issueLabels(t: Task, known: Set<string>): { labels: string[]; unknown: string[] } {
  const want = new Set<string>(["type:task", ...t.labels]);
  const m = /^WS(\d+)/.exec(t.workstream);
  if (m) want.add(`ws:${(m[1] as string).padStart(2, "0")}`);
  if (t.agentReady) want.add("agent:ready");
  const labels: string[] = [];
  const unknown: string[] = [];
  for (const l of want) (known.has(l) ? labels : unknown).push(l);
  return { labels, unknown };
}
