/**
 * Whether an answer of engined fits its request. engined is an untrusted child, so hostd checks the whole plan itself:
 * what a plan is stands beside `solve-request` in packages/spec-schema.
 */
import type { SolveRequest, SolveResult } from "@hn/spec-schema";

type Plan = Extract<SolveResult, { status: "solved" }>;
type Reason = Plan["placed"][number]["reasons"][number];
interface Span {
  start: number;
  end: number;
}

const spanOf = ({ start, minutes }: { start: number; minutes: number }): Span => ({
  start,
  end: start + minutes,
});
/** Whether less than `gap` minutes are between the two. */
const areNear = (a: Span, b: Span, gap = 0) => a.start < b.end + gap && b.start < a.end + gap;

/** Every task once, in a window, beside everything else, with every rule kept and every reason true. */
export function isPlan({ fixed, tasks, rules }: SolveRequest, { placed, unplaced }: Plan): boolean {
  // The spec says that no id is in the two lists twice.
  const named = new Set([...placed, ...unplaced].map(({ id }) => id));
  if (named.size !== tasks.length || !tasks.every(({ id }) => named.has(id))) return false;

  const starts = new Map(placed.map(({ id, start }) => [id, start]));
  const spans = new Map<string, Span>();
  for (const { id, minutes, required } of tasks) {
    const start = starts.get(id);
    if (start !== undefined) spans.set(id, spanOf({ start, minutes }));
    else if (required) return false;
  }
  const blocks = new Map(fixed.map((block) => [block.id, spanOf(block)]));
  const windows = new Map(tasks.map((task) => [task.id, task.windows.map(spanOf)]));
  const rulesById = new Map(rules.map((rule) => [rule.id, rule]));

  const isInWindow = (id: string, { start, end }: Span) =>
    (windows.get(id) ?? []).some((window) => window.start <= start && end <= window.end);
  const isBlocked = (id: string, span: Span, by: string) => {
    const other = blocks.get(by) ?? (by === id ? undefined : spans.get(by));
    return other !== undefined && areNear(span, other);
  };
  /** Whether the rule forbids the task this place, beside the places of the others. */
  const isForbidden = (id: string, span: Span, by: string) => {
    const rule = rulesById.get(by);
    if (rule?.kind === "gap") {
      const others = rule.tasks.includes(id) ? rule.tasks.filter((other) => other !== id) : [];
      return others.some((other) => {
        const place = spans.get(other);
        return place !== undefined && areNear(span, place, rule.minutes);
      });
    }
    const before = rule?.before === id ? span : spans.get(rule?.before ?? "");
    const after = rule?.after === id ? span : spans.get(rule?.after ?? "");
    const isAboutIt = rule?.before === id || rule?.after === id;
    return isAboutIt && before !== undefined && after !== undefined && after.start < before.end;
  };
  const isTrue = (id: string, { start, end }: Span, reason: Reason) => {
    const earlier = { start: start - 1, end: end - 1 };
    if (reason.code === "window") return !isInWindow(id, earlier);
    return reason.code === "blocked"
      ? isBlocked(id, earlier, reason.id)
      : isForbidden(id, earlier, reason.id);
  };

  return placed.every(({ id, reasons }) => {
    const span = spans.get(id) as Span;
    return (
      isInWindow(id, span) &&
      ![...blocks.keys(), ...spans.keys()].some((by) => isBlocked(id, span, by)) &&
      !rules.some((rule) => isForbidden(id, span, rule.id)) &&
      reasons.every((reason) => isTrue(id, span, reason))
    );
  });
}

/** Only ids of the request, and a required task among them: a plan may leave out all others. */
export function isConflict({ fixed, tasks, rules }: SolveRequest, conflict: string[]): boolean {
  const known = new Set([...fixed, ...tasks, ...rules].map(({ id }) => id));
  const required = new Set(tasks.filter((task) => task.required).map(({ id }) => id));
  return conflict.every((id) => known.has(id)) && conflict.some((id) => required.has(id));
}
