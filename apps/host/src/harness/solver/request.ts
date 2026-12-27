/** Turns the records that a `solve` call names into a `solve-request`: numbers and made-up ids, nothing of the user. */
import {
  CORE_ENTITIES,
  type DataClass,
  type SolveRequest,
  type SolveToolArgs,
} from "@hn/spec-schema";
import { type Found, isVisibleField, type Records, strictest } from "../../store/index";

const MINUTE = 60_000;
const FIRST = Date.parse("0001-01-01T00:00:00Z");
const LAST = Date.parse("9999-12-31T00:00:00Z");

export interface Problem {
  error:
    | "not_found"
    | "above_clearance"
    | "repeats"
    | "no_start"
    | "no_length"
    | "too_long"
    | "no_window"
    | "window_too_short"
    | "out_of_range";
  id?: string;
  field?: string;
}
/** What an id of the request stands for: a record, or a rule by its place in the arguments. */
export type Named = { id: string } | { rule: number };

/** What the answer to a call says something about, whatever it is. */
export interface Source {
  dataClass: DataClass;
  isTrusted: boolean;
}
export interface Built {
  request: SolveRequest;
  names: ReadonlyMap<string, Named>;
  /** When minute 0 is, in milliseconds. */
  zero: number;
}

class Refused extends Error {
  readonly problem: Problem;
  constructor(problem: Problem) {
    super(problem.error);
    this.problem = problem;
  }
}

/** The arguments must have passed the spec. */
export function buildRequest(
  args: SolveToolArgs,
  records: Records,
  limit: DataClass,
): (Built | { problem: Problem }) & Source {
  const { tasks, fixed = [] } = args;
  const found = new Map<string, Found>();
  let missing: Problem | undefined;
  for (const id of [...tasks.map((task) => task.id), ...fixed]) {
    const [record] = records.find({ id }, limit);
    if (record) found.set(id, record);
    else missing ??= { error: "not_found", id };
  }
  const classes = [...found.values()].map(({ dataClass }) => dataClass);
  const isTrusted = [...found.values()].every(({ row }) =>
    ["user", "system"].includes(`${row.trust}`),
  );
  const source = () => ({ dataClass: strictest(classes), isTrusted });
  // The same for an id that never existed, one that was deleted and one that the run may not see.
  if (missing) return { problem: missing, ...source() };

  /** A field of a record that was found. Its class counts, whatever its value is. */
  const read = (id: string, field: string): unknown => {
    const { type, row } = found.get(id) as Found;
    if (!isVisibleField(type, field, limit))
      throw new Refused({ error: "above_clearance", id, field });
    classes.push(
      (["shareable", "pseudonymizable"] as const).find((c) => isVisibleField(type, field, c)) ??
        "local_only",
    );
    return row[field];
  };
  try {
    return { ...build(args, (id) => (found.get(id) as Found).type, read), ...source() };
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    return { problem: error.problem, ...source() };
  }
}

function build(
  { start, end, tasks, fixed = [], rules = [] }: SolveToolArgs,
  typeOf: (id: string) => string,
  read: (id: string, field: string) => unknown,
): Built {
  const zero = Math.ceil(Date.parse(start) / MINUTE) * MINUTE;
  const horizon = Math.floor((Date.parse(end) - zero) / MINUTE);
  // Beyond them a date in another offset may have no four digits for its year.
  if (!(Date.parse(start) >= FIRST && Date.parse(end) <= LAST)) {
    throw new Refused({ error: "out_of_range" });
  }
  if (horizon < 1) throw new Refused({ error: "window_too_short" });

  const has = (id: string, field: string) => {
    const spec = CORE_ENTITIES[typeOf(id) as keyof typeof CORE_ENTITIES];
    return Object.hasOwn(spec.shape, field);
  };
  /** Milliseconds from minute 0. */
  const timesOf = (id: string): { start?: number | undefined; end?: number | undefined } => {
    if (!has(id, "start")) return {};
    const at = (field: string) => {
      const value = read(id, field);
      return value === undefined ? undefined : Date.parse(String(value)) - zero;
    };
    const times = { start: at("start"), end: at("end") };
    // hostd cannot tell when else it takes place.
    if (read(id, "recurrence") !== undefined) throw new Refused({ error: "repeats", id });
    return times;
  };
  const lengthOf = (id: string) => {
    const effort = has(id, "effort_minutes") ? read(id, "effort_minutes") : undefined;
    if (effort !== undefined) return Number(effort);
    const times = timesOf(id);
    return times.start === undefined || times.end === undefined
      ? 0
      : Math.ceil((times.end - times.start) / MINUTE);
  };
  /** The part in the horizon, or nothing when that is less than a minute. */
  const span = (from: number, to: number) => {
    const [first, last] = [Math.max(from, 0), Math.min(to, horizon)];
    return last > first ? [{ start: first, minutes: last - first }] : [];
  };

  const names = new Map<string, Named>();
  const nameOf = new Map<string, string>();
  const name = (id: string, named: Named) => {
    names.set(id, named);
    if ("id" in named) nameOf.set(named.id, id);
    return id;
  };
  const request: SolveRequest = {
    engine: "schedule",
    // The same for every call, so that the same records give the same plan.
    seed: 0,
    horizon,
    fixed: fixed.flatMap((id, n) => {
      const { start: from, end: to } = timesOf(id);
      if (from === undefined) throw new Refused({ error: "no_start", id });
      if (to === undefined || !(to >= from)) throw new Refused({ error: "no_length", id });
      if (to === from) return [];
      // Outward: nothing may touch any part of it.
      const [block] = span(Math.floor(from / MINUTE), Math.ceil(to / MINUTE));
      return block ? [{ id: name(`f${n + 1}`, { id }), ...block }] : [];
    }),
    tasks: tasks.map((task, n) => {
      const { id, between, required = false, priority = 5 } = task;
      const length = task.length_minutes ?? lengthOf(id);
      if (!(length >= 1)) throw new Refused({ error: "no_length", id });
      if (length > horizon) throw new Refused({ error: "too_long", id });
      // Inward: the task must lie in the span.
      const windows = between?.flatMap((within) =>
        span(
          Math.ceil((Date.parse(within.start) - zero) / MINUTE),
          Math.floor((Date.parse(within.end) - zero) / MINUTE),
        ),
      ) ?? [{ start: 0, minutes: horizon }];
      if (windows.length === 0) throw new Refused({ error: "no_window", id });
      return { id: name(`t${n + 1}`, { id }), minutes: length, windows, required, priority };
    }),
    rules: rules.map((rule, n) => {
      const id = name(`r${n + 1}`, { rule: n });
      const task = (record: string) => nameOf.get(record) as string;
      return rule.kind === "gap"
        ? { kind: rule.kind, id, tasks: rule.tasks.map(task), minutes: rule.minutes }
        : { kind: rule.kind, id, before: task(rule.before), after: task(rule.after) };
    }),
  };
  return { request, names, zero };
}
