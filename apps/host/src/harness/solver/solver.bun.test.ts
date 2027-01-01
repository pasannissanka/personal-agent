/** hostd's side of `solve`, with a fake engine on a real store. */
import { describe, expect, test } from "bun:test";
import type { DataClass, LogEvent, SolveRequest, SolveToolArgs } from "@hn/spec-schema";
import { createRng, type Rng } from "@hn/testkit";
import { validate } from "@hn/validate";
import { Beside, childrenUp, LaunchError } from "../../launcher/index";
import { IS_WINDOWS } from "../../launcher/windows";
import { EventLog, entityProjector } from "../../store/index";
import { type Json, stamp, tempStore } from "../dispatch/setup.bun.test";

type Reason = { code: string; id?: string };
type Plan = {
  status: "solved";
  optimal: boolean;
  placed: { id: string; start: number; reasons: Reason[] }[];
  unplaced: { id: string }[];
};
type Engine = (request: SolveRequest, signal: AbortSignal) => unknown;

/** A string that the engine or a fault report must never see. */
const CANARY = "zz-synthetic-canary";
const pause = () => new Promise((resolve) => setTimeout(resolve, 20));
const id = (k: number) => `01${String(k).padStart(24, "0")}`;
/** A time of the test day, "hh:mm" or "hh:mm:ss". */
const at = (time: string, zone = "+01:00") =>
  `2026-03-02T${time.length === 5 ? `${time}:00` : time}${zone}`;
const BODY: Record<string, Json> = {
  task: { kind: "task", title: CANARY, status: "todo" },
  calendar_event: { kind: "shift", title: CANARY, fixed: true, participants: [] },
  plan_block: { block_type: "focus", locked: true, reason_codes: [] },
  transaction: { kind: "budget", amount: "-1.00", currency: "EUR", start: at("09:00") },
};

async function node(engine: Engine = (r) => plan(r), more: { beside?: Beside } = {}) {
  // Not a static import, so that each test fails on its own while the module is missing.
  const { Solver } = await import("./index");
  const store = await tempStore();
  const log = new EventLog(store, [entityProjector]);
  const requests: string[] = [];
  const faults: unknown[] = [];
  const signals: AbortSignal[] = [];
  const solver = new Solver({
    store,
    ...more,
    onFault: (e) => faults.push(e),
    run: async (text, signal) => {
      requests.push(text);
      signals.push(signal);
      const out = await engine(JSON.parse(text), signal);
      return typeof out === "string" ? out : JSON.stringify(out);
    },
  });
  const append = (verb: string, type: string, k: number, payload: Json, extra: Json = {}) => {
    const event = {
      ...stamp(),
      source: "test",
      kind: `${type}.${verb}`,
      entity_ref: { type, id: id(k) },
      payload,
      provenance: { source: "testkit" },
      trust: "user",
      data_class: type === "transaction" ? "local_only" : "pseudonymizable",
      ...extra,
    };
    log.append([event as LogEvent]);
  };
  const put = (k: number, type: string, over: Json = {}, extra: Json = {}) =>
    append("created", type, k, { ...BODY[type], ...over }, extra);
  const solve = (args: Json, limit: DataClass = "local_only") => {
    const full = { engine: "schedule", start: at("09:00"), end: at("17:00"), ...args };
    expect(validate("tool-args-solve", full).ok).toBe(true);
    return solver.solve(full as SolveToolArgs, { limit });
  };
  /** The request of the last call, which must have passed its spec. */
  const sent = () => {
    const request = JSON.parse(requests.at(-1) ?? "null");
    expect(validate("solve-request", request)).toMatchObject({ ok: true });
    return request as SolveRequest;
  };
  const snapshot = () => [store.all("SELECT seq FROM event").length, log.stateHash()];
  return { solver, put, append, solve, sent, requests, faults, signals, snapshot };
}
const task = (k: number, over: Json = {}) => ({ id: id(k), ...over });
const event = (start: string, end?: string, over: Json = {}) => ({
  start: at(start),
  ...(end && { end: at(end) }),
  ...over,
});

// ---- an independent oracle, and a greedy engine on top of it --------------------------------------

type Starts = Map<string, number>;
const length = (r: SolveRequest, key: string) =>
  [...r.tasks, ...r.fixed].find((x) => x.id === key)?.minutes ?? 0;
const overlap = (a: number, al: number, b: number, bl: number) => a < b + bl && b < a + al;
const inWindows = (r: SolveRequest, key: string, start: number) =>
  (r.tasks.find((t) => t.id === key)?.windows ?? []).some(
    (w) => w.start <= start && start + length(r, key) <= w.start + w.minutes,
  ) && start + length(r, key) <= r.horizon;
function ruleHolds(r: SolveRequest, rule: SolveRequest["rules"][number], starts: Starts) {
  const end = (key: string) => (starts.get(key) ?? 0) + length(r, key);
  if (rule.kind === "order") {
    const both = starts.has(rule.before) && starts.has(rule.after);
    return !both || (starts.get(rule.after) as number) >= end(rule.before);
  }
  const placed = rule.tasks.filter((key) => starts.has(key));
  return placed.every((a, n) =>
    placed.slice(n + 1).every((b) => {
      const apart = (x: string, y: string) => (starts.get(y) as number) - end(x) >= rule.minutes;
      return apart(a, b) || apart(b, a);
    }),
  );
}
/** Everything that keeps `key` from `start`, as reasons. */
function against(r: SolveRequest, key: string, start: number, starts: Starts): Reason[] {
  const others = new Map([...starts].filter(([other]) => other !== key));
  const hits = (other: string, from: number) =>
    overlap(start, length(r, key), from, length(r, other));
  const blocked = [
    ...r.fixed.filter((f) => hits(f.id, f.start)).map((f) => f.id),
    ...[...others].filter(([other, from]) => hits(other, from)).map(([other]) => other),
  ];
  const moved = new Map(others).set(key, start);
  const broken = r.rules.filter((rule) => !ruleHolds(r, rule, moved));
  return [
    ...(start < 0 || !inWindows(r, key, start) ? [{ code: "window" }] : []),
    ...blocked.map((other) => ({ code: "blocked", id: other })),
    ...broken.map((rule) => ({ code: "rule", id: rule.id })),
  ];
}
function wrong(r: SolveRequest, answer: Plan) {
  const starts: Starts = new Map(answer.placed.map((p) => [p.id, p.start]));
  const named = [...answer.placed, ...answer.unplaced].map((p) => p.id);
  if (String(named.sort()) !== String(r.tasks.map((t) => t.id).sort())) return true;
  if (r.tasks.some((t) => t.required && !starts.has(t.id))) return true;
  return answer.placed.some((p) => {
    // A rule that the plan breaks shows here too: it keeps one of its tasks from its start.
    if (against(r, p.id, p.start, starts).length > 0) return true;
    const truths = against(r, p.id, p.start - 1, starts).map((t) => JSON.stringify(t));
    return p.reasons.some((reason) => !truths.includes(JSON.stringify(reason)));
  });
}
/** Places the tasks in the order of the request, each as early as it can be. */
function plan(r: SolveRequest): Plan {
  const starts: Starts = new Map();
  for (const t of r.tasks) {
    for (let start = 0; start + t.minutes <= r.horizon; start++) {
      if (against(r, t.id, start, starts).length > 0) continue;
      starts.set(t.id, start);
      break;
    }
  }
  const placed = [...starts].map(([key, start]) => {
    return { id: key, start, reasons: against(r, key, start - 1, starts).slice(0, 16) };
  });
  const unplaced = r.tasks.filter((t) => !starts.has(t.id)).map((t) => ({ id: t.id }));
  return { status: "solved", optimal: false, placed, unplaced };
}

// ---- the request ----------------------------------------------------------------------------------

describe("the request", () => {
  test("C-26 it holds schema words, made-up ids and numbers, and the same bytes each time", async () => {
    const n = await node();
    n.put(1, "task", { effort_minutes: 30, due: at("16:00") });
    n.put(2, "calendar_event", event("10:00", "11:00"));
    n.put(3, "task", { effort_minutes: 45 });
    const args = {
      tasks: [task(1, { required: true, priority: 9 }), task(3)],
      fixed: [id(2)],
      rules: [
        { kind: "gap", tasks: [id(1), id(3)], minutes: 15 },
        { kind: "order", before: id(3), after: id(1) },
      ],
    };
    await n.solve(args);
    await n.solve(args);
    expect(n.requests[1]).toBe(n.requests[0] as string);
    const request = n.sent();
    const strings: string[] = [];
    JSON.stringify(request, (_, v) => {
      if (typeof v === "string") strings.push(v);
      return v;
    });
    for (const s of strings) expect(s).toMatch(/^(schedule|gap|order|[ftr]\d+)$/);
    const [a, b] = request.tasks;
    const window = [{ start: 0, minutes: 480 }];
    expect(a).toMatchObject({ minutes: 30, required: true, priority: 9, windows: window });
    expect(b).toMatchObject({ minutes: 45, required: false, priority: 5, windows: window });
    expect(request.horizon).toBe(480);
    expect(request.fixed).toEqual([{ id: expect.any(String), start: 60, minutes: 60 }]);
    expect(request.rules).toEqual([
      { kind: "gap", id: expect.any(String), tasks: [a?.id, b?.id] as string[], minutes: 15 },
      { kind: "order", id: expect.any(String), before: b?.id as string, after: a?.id as string },
    ]);
  });

  test.each<[string, string, string, number]>([
    ["seconds at both ends", "09:00:30", "17:00:45", 479],
    ["a fraction of a second", "09:00:00.500", "17:00:00", 479],
  ])("the horizon has whole minutes only: %s", async (_name, start, end, horizon) => {
    const n = await node();
    n.put(1, "task", { effort_minutes: 30 });
    await n.solve({ start: at(start), end: at(end), tasks: [task(1)] });
    expect(n.sent().horizon).toBe(horizon);
  });

  test.each<[string, Json, [number, number][]]>([
    ["rounded outward", event("10:00:30", "10:59:01"), [[60, 60]]],
    ["clipped at the start", event("08:00", "09:30"), [[0, 30]]],
    ["clipped at the end", event("16:30", "18:00"), [[450, 30]]],
    ["in another offset", { start: at("08:00", "Z"), end: at("09:00", "Z") }, [[0, 60]]],
    ["over before the window", event("07:00", "09:00"), []],
    ["after the window", event("18:00", "19:00"), []],
    ["of no length", event("10:00", "10:00"), []],
  ])("a fixed block is %s", async (_name, times, blocks) => {
    const n = await node();
    n.put(1, "task", { effort_minutes: 30 });
    n.put(2, "calendar_event", times);
    await n.solve({ tasks: [task(1)], fixed: [id(2)] });
    expect(n.sent().fixed.map((f) => [f.start, f.minutes] as [number, number])).toEqual(blocks);
  });

  test.each<[string, string, Json, Json, number]>([
    [
      "length_minutes before effort_minutes",
      "task",
      { effort_minutes: 30 },
      { length_minutes: 20 },
      20,
    ],
    ["effort_minutes", "task", { effort_minutes: 30 }, {}, 30],
    ["end minus start, rounded up", "calendar_event", event("10:00", "10:01:30"), {}, 2],
    [
      "length_minutes for a record that repeats",
      "plan_block",
      event("10:00", "11:00", { recurrence: "FREQ=DAILY" }),
      { length_minutes: 25 },
      25,
    ],
  ])("the length of a task is %s", async (_name, type, over, arg, minutes) => {
    const n = await node();
    n.put(1, type, over);
    await n.solve({ tasks: [task(1, arg)] });
    expect(n.sent().tasks[0]?.minutes).toBe(minutes);
  });

  test("between spans are rounded inward and clipped, and a sliver is left out", async () => {
    const n = await node();
    n.put(1, "task", { effort_minutes: 30 });
    const span = (start: string, end: string) => ({ start: at(start), end: at(end) });
    const between = [
      span("10:00:30", "11:00:30"),
      span("08:00", "09:30"),
      span("12:00:10", "12:01:50"),
      span("16:00", "18:00"),
    ];
    await n.solve({ tasks: [task(1, { between })] });
    expect(n.sent().tasks[0]?.windows).toEqual([
      { start: 61, minutes: 59 },
      { start: 0, minutes: 30 },
      { start: 420, minutes: 60 },
    ]);
  });

  const repeats = { recurrence: "FREQ=WEEKLY" };
  const sliver = { between: [{ start: at("10:00:10"), end: at("10:00:50") }] };
  const short = { start: at("09:00:30"), end: at("09:01:30") };
  const late = { start: "9999-12-31T08:00:00-12:00", end: "9999-12-31T20:00:00-12:00" };
  const early = { start: "0000-01-01T08:00:00+12:00", end: "0000-01-01T20:00:00+12:00" };
  test.each<[string, string, Json, Json, Json]>([
    ["a window at the end of time", "task", { effort_minutes: 1 }, late, { error: "out_of_range" }],
    ["one at its start", "task", { effort_minutes: 1 }, early, { error: "out_of_range" }],
    ["no whole minute", "task", { effort_minutes: 1 }, short, { error: "window_too_short" }],
    ["a task without a length", "task", {}, {}, { error: "no_length", id: id(1) }],
    ["an effort of 0", "task", { effort_minutes: 0 }, {}, { error: "no_length", id: id(1) }],
    [
      "a task that ends when it starts",
      "calendar_event",
      event("10:00", "10:00"),
      {},
      { error: "no_length", id: id(1) },
    ],
    [
      "longer than the horizon",
      "task",
      { effort_minutes: 481 },
      {},
      { error: "too_long", id: id(1) },
    ],
    ["no span left", "task", { effort_minutes: 5 }, sliver, { error: "no_window", id: id(1) }],
    [
      "a task that repeats",
      "calendar_event",
      event("10:00", "11:00", repeats),
      {},
      { error: "repeats", id: id(1) },
    ],
  ])("%s is a problem, and the engine is not called", async (_name, type, over, how, problem) => {
    const n = await node();
    n.put(1, type, over);
    const { between, ...window } = how;
    const out = await n.solve({ ...window, tasks: [task(1, between ? { between } : {})] });
    expect(out).toMatchObject({ problem });
    expect((out as { problem: object }).problem).toEqual(problem as never);
    expect(n.requests).toEqual([]);
  });

  test.each<[string, string, Json, string]>([
    ["without start", "task", {}, "no_start"],
    ["without end", "calendar_event", event("10:00"), "no_length"],
    ["that ends before it starts", "calendar_event", event("11:00", "10:00"), "no_length"],
    ["that repeats", "plan_block", event("10:00", "11:00", repeats), "repeats"],
  ])("a fixed record %s is a problem", async (_name, type, over, error) => {
    const n = await node();
    n.put(1, "task", { effort_minutes: 30 });
    n.put(2, type, over);
    const out = await n.solve({ tasks: [task(1)], fixed: [id(2)] });
    expect(out).toMatchObject({ problem: { error, id: id(2) } });
    expect(n.requests).toEqual([]);
  });
});

// ---- clearance, trust, class ----------------------------------------------------------------------

describe("records", () => {
  test("C-04 unknown, deleted and hidden ids give the same problem and no request", async () => {
    const n = await node();
    n.put(1, "task", { effort_minutes: 30 });
    n.put(2, "task", { effort_minutes: 30 });
    n.append("deleted", "task", 2, {});
    n.put(3, "transaction", {}, { trust: "untrusted" });
    for (const k of [9, 2, 3]) {
      const problem = { error: "not_found", id: id(k) } as const;
      const alone = await n.solve({ tasks: [task(k)] }, "pseudonymizable");
      expect(alone).toEqual({ problem, dataClass: "shareable", isTrusted: true });
      const fixed = await n.solve({ tasks: [task(1)], fixed: [id(k)] }, "pseudonymizable");
      expect(fixed).toEqual({ problem, dataClass: "pseudonymizable", isTrusted: true });
    }
    expect(n.requests).toEqual([]);
  });

  test("C-04 a field above the limit is not read", async () => {
    const n = await node();
    const open = { data_class: "shareable" };
    n.put(1, "task", { effort_minutes: 30 }, open);
    n.put(2, "calendar_event", event("10:00", "11:00"), open);
    const denied = (k: number, field: string) => ({
      problem: { error: "above_clearance", id: id(k), field },
    });
    const first = await n.solve({ tasks: [task(1)] }, "shareable");
    expect(first).toMatchObject(denied(1, "effort_minutes"));
    const given = [task(1, { length_minutes: 30 })];
    const fixed = await n.solve({ tasks: given, fixed: [id(2)] }, "shareable");
    expect(fixed).toMatchObject(denied(2, "start"));
    expect(n.requests).toEqual([]);
  });

  test.each<[string, string, string, Json, DataClass]>([
    ["only its length is given", "task", "shareable", { length_minutes: 30 }, "shareable"],
    ["its effort is used", "task", "shareable", {}, "pseudonymizable"],
    ["the record is local_only", "transaction", "local_only", { length_minutes: 30 }, "local_only"],
  ])("C-04 the class when %s", async (_name, type, data_class, arg, expected) => {
    const n = await node();
    n.put(1, type, type === "task" ? { effort_minutes: 30 } : {}, { data_class });
    const out = await n.solve({ tasks: [task(1, arg)] });
    expect(out).toMatchObject({ answer: { status: "plan" }, dataClass: expected, isTrusted: true });
  });

  test.each<[string, Engine]>([
    ["a plan", (r) => plan(r)],
    ["a failure", () => "not JSON"],
  ])("C-19 one untrusted record makes %s untrusted", async (_name, engine) => {
    const n = await node(engine);
    n.put(1, "task", { effort_minutes: 30 });
    n.put(2, "calendar_event", event("10:00", "11:00"), { trust: "untrusted" });
    const out = await n.solve({ tasks: [task(1)], fixed: [id(2)] });
    expect(out).toMatchObject({ isTrusted: false, dataClass: "pseudonymizable" });
  });
});

// ---- the answer -----------------------------------------------------------------------------------

/** 09:00 to 17:00. A block at 10:40 to 11:40, and six tasks that are told apart by their length. */
const LENGTHS = { a: 30, b: 45, g: 10, d: 20, c: 60, e: 25 };
type Name = keyof typeof LENGTHS;
const NAMES = Object.keys(LENGTHS) as Name[];
const rec = (name: Name) => id(NAMES.indexOf(name) + 1);
const FIXED = id(20);

async function scene(engine: (ids: Ids, request: SolveRequest) => unknown) {
  const n = await node((r) => {
    const of = (name: Name) => r.tasks.find((t) => t.minutes === LENGTHS[name])?.id as string;
    const [gap, order, later] = r.rules.map((rule) => rule.id) as [string, string, string];
    const tasks = Object.fromEntries(NAMES.map((name) => [name, of(name)])) as Record<Name, string>;
    return engine({ ...tasks, f: r.fixed[0]?.id as string, gap, order, later }, r);
  });
  NAMES.forEach((name, k) => {
    n.put(k + 1, "task", { effort_minutes: LENGTHS[name] });
  });
  n.put(20, "calendar_event", event("10:40", "11:40"));
  const run = (window: Json = {}) =>
    n.solve({
      ...window,
      tasks: NAMES.map((name) => {
        const span = [{ start: at("12:00"), end: at("14:00") }];
        const over = name === "a" ? { required: true } : name === "c" ? { between: span } : {};
        return { id: rec(name), ...over };
      }),
      fixed: [FIXED],
      rules: [
        { kind: "gap", tasks: [rec("a"), rec("b")], minutes: 15 },
        { kind: "order", before: rec("b"), after: rec("g") },
        { kind: "order", before: rec("a"), after: rec("c") },
      ],
    });
  return { ...n, run };
}
type Ids = Record<Name | "f" | "gap" | "order" | "later", string>;
const WINDOW = { code: "window" };
const blocked = (key: string) => ({ code: "blocked", id: key });
const rule = (key: string) => ({ code: "rule", id: key });
function good(i: Ids): Plan {
  const place = (key: string, start: number, ...reasons: Reason[]) => ({ id: key, start, reasons });
  const placed = [
    place(i.a, 0, WINDOW),
    place(i.b, 45, rule(i.gap)),
    place(i.g, 90, blocked(i.b), rule(i.order)),
    place(i.d, 160, blocked(i.f)),
    place(i.c, 180, WINDOW),
  ];
  return { status: "solved", optimal: true, placed, unplaced: [{ id: i.e }] };
}
/** The good plan with one task changed. */
const change = (i: Ids, name: Name, over: Partial<Plan["placed"][number]>) => {
  const answer = good(i);
  const placed = answer.placed.map((p) => (p.id === i[name] ? { ...p, ...over } : p));
  return { ...answer, placed };
};
const moved = (name: Name, start: number) => (i: Ids) => change(i, name, { start, reasons: [] });
const claims = (name: Name, reason: (i: Ids) => Reason) => (i: Ids) =>
  change(i, name, { reasons: [reason(i)] });

describe("the answer", () => {
  test.each<[string, string, (start: string) => string]>([
    ["+05:30", "+05:30", (t) => at(t, "+05:30")],
    ["Z", "Z", (t) => at(t, "Z")],
  ])("a plan has record ids, rule numbers and times in %s", async (_name, zone, time) => {
    const n = await scene(good);
    // The same instants as the day in +01:00, so that the fixed block stays where it is.
    const local = (utcMinutes: number) => {
      const shift = zone === "Z" ? 0 : 330;
      const clock = new Date(Date.UTC(2026, 2, 2, 8, utcMinutes + shift)).toISOString();
      return time(clock.slice(11, 19));
    };
    const out = await n.run({ start: local(0), end: local(480) });
    const reason = (code: string, more: Json = {}) => ({ code, ...more });
    const placed = (name: Name, from: number, ...reasons: Json[]) => {
      const end = local(from + LENGTHS[name]);
      return { id: rec(name), start: local(from), end, reasons };
    };
    expect(out).toEqual({
      answer: {
        status: "plan",
        optimal: true,
        placed: [
          placed("a", 0, reason("window")),
          placed("b", 45, reason("rule", { rule: 0 })),
          placed("g", 90, reason("blocked", { id: rec("b") }), reason("rule", { rule: 1 })),
          placed("d", 160, reason("blocked", { id: FIXED })),
          placed("c", 180, reason("window")),
        ],
        unplaced: [rec("e")],
      },
      dataClass: "pseudonymizable",
      isTrusted: true,
    });
    expect(n.faults).toEqual([]);
  });

  test("a conflict names records and rules, and nothing is written", async () => {
    const n = await scene((i) => ({ status: "infeasible", conflict: [i.a, i.f, i.later] }));
    const before = n.snapshot();
    expect(await n.run()).toMatchObject({
      answer: { status: "no_plan", conflict: [{ id: rec("a") }, { id: FIXED }, { rule: 2 }] },
    });
    expect(n.snapshot()).toEqual(before);
  });

  test.each<[string, (i: Ids) => unknown]>([
    ["a task is missing", (i) => ({ ...good(i), unplaced: [] })],
    ["a task is unknown", (i) => ({ ...good(i), unplaced: [{ id: i.e }, { id: "t99" }] })],
    ["a task is twice", (i) => ({ ...good(i), unplaced: [{ id: i.e }, { id: i.a }] })],
    ["a fixed block is a task", (i) => ({ ...good(i), unplaced: [{ id: i.e }, { id: i.f }] })],
    [
      "a required task has no place",
      (i) => {
        const answer = good(i);
        const placed = answer.placed
          .filter((p) => p.id !== i.a)
          .map((p) => ({ ...p, reasons: [] }));
        return { ...answer, placed, unplaced: [{ id: i.e }, { id: i.a }] };
      },
    ],
    ["a task starts before its window", moved("c", 179)],
    ["a task ends after its window", moved("c", 241)],
    ["a task ends after the horizon", moved("d", 461)],
    ["a task overlaps a fixed block", moved("d", 159)],
    ["two tasks overlap", moved("g", 89)],
    ["a gap rule is broken", moved("b", 44)],
    ["an order rule is broken", moved("g", 30)],
    ["a window reason is untrue", claims("b", () => WINDOW)],
    ["a block reason is untrue", claims("a", (i) => blocked(i.f))],
    ["a task blocks itself", claims("d", (i) => blocked(i.d))],
    ["a task without a place blocks", claims("d", (i) => blocked(i.e))],
    ["a gap rule of other tasks is the reason", claims("d", (i) => rule(i.gap))],
    ["an order rule that does not bind is the reason", claims("c", (i) => rule(i.later))],
    ["a reason names an unknown id", claims("d", () => blocked("f99"))],
    ["a rule blocks", claims("g", (i) => blocked(i.order))],
    ["a fixed block is a rule", claims("d", (i) => rule(i.f))],
    ["a conflict has an unknown id", () => ({ status: "infeasible", conflict: ["t99"] })],
    ["a conflict has no task", (i) => ({ status: "infeasible", conflict: [i.gap, i.f] })],
    ["a conflict has no required task", (i) => ({ status: "infeasible", conflict: [i.b, i.g] })],
    ["the request is called invalid", () => ({ status: "refused", code: "invalid_request" })],
    ["the answer is empty", () => ""],
    ["the answer is cut", (i) => JSON.stringify(good(i)).slice(0, -5)],
    ["the answer is not JSON", () => CANARY],
    ["more follows the answer", (i) => `${JSON.stringify(good(i))}{}`],
    ["the answer has an extra key", (i) => ({ ...good(i), note: CANARY })],
  ])("C-26 never a plan when %s", async (_name, answer) => {
    const n = await scene(answer);
    const failed = { failure: "tool_error", dataClass: "pseudonymizable", isTrusted: true };
    expect(await n.run()).toEqual(failed as never);
    expect(n.faults).toHaveLength(1);
    const fault = n.faults[0] as Error;
    expect(`${fault} ${fault.stack} ${JSON.stringify(fault)}`).not.toContain(CANARY);
  });

  test("C-08 an engine that reaches its limit is the failure limit", async () => {
    const n = await scene(() => ({ status: "refused", code: "limit" }));
    expect(await n.run()).toMatchObject({ failure: "limit" });
  });

  test.each<[string, Error, string]>([
    ["is late", new LaunchError("launcher.call_timeout", "synthetic"), "timeout"],
    ["says too much", new LaunchError("launcher.output_too_large" as never, "x"), "unavailable"],
    ["does not start", new LaunchError("launcher.refused", "synthetic"), "unavailable"],
    ["breaks", new Error("synthetic"), "unavailable"],
  ])("C-08 an engine that %s gives no plan", async (_name, error, failure) => {
    const n = await scene(() => Promise.reject(error));
    expect(await n.run()).toMatchObject({ failure, dataClass: "pseudonymizable" });
    expect(n.faults).toEqual([error]);
  });

  test("C-08 when one cannot be killed, no other one starts", async () => {
    let runs = 0;
    const n = await scene(() => {
      runs++;
      return Promise.reject(new LaunchError("launcher.kill_failed", "synthetic"));
    });
    const results = await Promise.all([n.run(), n.run()]);
    expect([...results, await n.run()].map((r) => "failure" in r && r.failure)).toEqual(
      Array(3).fill("unavailable"),
    );
    expect(runs).toBe(1);
  });

  test("C-08 one engine at a time, four calls wait, and close ends them", async () => {
    const held: (() => void)[] = [];
    const n = await node(
      (r, signal) =>
        new Promise((resolve, reject) => {
          held.push(() => resolve(plan(r)));
          signal.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    );
    n.put(1, "task", { effort_minutes: 30 });
    const call = () => n.solve({ tasks: [task(1)] });
    const calls = Array.from({ length: 5 }, call);
    await pause();
    expect(n.requests).toHaveLength(1);
    expect(await call()).toMatchObject({ failure: "unavailable" });
    held[0]?.();
    expect(await calls[0]).toMatchObject({ answer: { status: "plan" } });
    await pause();
    expect(n.requests).toHaveLength(2);
    n.solver.close();
    expect(n.signals[1]?.aborted).toBe(true);
    for (const rest of calls.slice(1)) expect(await rest).toMatchObject({ failure: "unavailable" });
    expect(await call()).toMatchObject({ failure: "unavailable" });
    expect(n.requests).toHaveLength(2);
  });
});

// ---- random records -------------------------------------------------------------------------------

const hhmm = (minute: number) =>
  `${String(9 + Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
function someArgs(rng: Rng, put: Awaited<ReturnType<typeof node>>["put"]) {
  const tasks = Array.from({ length: rng.int(2, 5) }, (_, k) => {
    put(k + 1, "task", { effort_minutes: rng.int(5, 90) });
    const from = rng.int(0, 240);
    const between = [{ start: at(hhmm(from)), end: at(hhmm(from + rng.int(90, 240))) }];
    const over = { ...(rng.int(0, 2) === 0 && { between }), required: rng.int(0, 3) === 0 };
    return task(k + 1, over);
  });
  const fixed = Array.from({ length: rng.int(0, 3) }, (_, k) => {
    const from = rng.int(0, 400);
    put(20 + k, "calendar_event", event(hhmm(from), hhmm(from + rng.int(1, 79))));
    return id(20 + k);
  });
  // Order rules go forward only, so that the greedy engine can follow them.
  const rules = tasks.slice(1).flatMap((t, k): Json[] => {
    const before = tasks[k]?.id as string;
    if (rng.int(0, 2) > 0) return [];
    if (rng.int(0, 1) === 0) return [{ kind: "order", before, after: t.id }];
    return [{ kind: "gap", tasks: [before, t.id], minutes: rng.int(1, 60) }];
  });
  return { tasks, fixed, rules };
}
function mutate(rng: Rng, r: SolveRequest, answer: Plan): Plan {
  const next: Plan = structuredClone(answer);
  const n = rng.int(0, next.placed.length - 1);
  const target = next.placed[n];
  if (!target) return next;
  const ids = [...r.tasks, ...r.fixed, ...r.rules].map((x) => x.id);
  const other = ids[rng.int(0, ids.length - 1)] as string;
  const how = rng.int(0, 3);
  if (how === 0) Object.assign(target, { start: rng.int(0, r.horizon), reasons: [] });
  if (how === 1) target.reasons = [[WINDOW, blocked(other), rule(other)][rng.int(0, 2)] as Reason];
  if (how === 2) next.unplaced.push(...next.placed.splice(n, 1).map(({ id }) => ({ id })));
  // Against another task or block, to the minute or one off.
  const from = [...next.placed, ...r.fixed].find((x) => x.id === other)?.start;
  const beside = (from ?? 0) + length(r, other) + rng.int(-1, 0);
  if (how === 3) Object.assign(target, { start: Math.max(0, beside), reasons: [] });
  return next;
}

test("C-04 C-19 the children beside engined have its marks before it starts, and only then", async () => {
  const beside = new Beside();
  const heard: unknown[] = [];
  const CLEAN = { mark: "shareable", untrusted: false } as const;
  const leave = beside.enter(CLEAN, () => heard.push(beside.marks));
  const release = Promise.withResolvers<void>();
  const seen: unknown[] = [];
  const n = await node(
    async (r) => {
      seen.push(beside.marks);
      await release.promise;
      return plan(r);
    },
    { beside },
  );
  n.put(1, "task", { effort_minutes: 30 });
  n.put(2, "task", { effort_minutes: 30 }, { trust: "untrusted", data_class: "local_only" });
  // It names a record that does not exist, so nothing goes to engined.
  await n.solve({ tasks: [task(2), task(9)] });
  expect([heard, n.requests]).toEqual([[], []]);

  const first = n.solve({ tasks: [task(1)] });
  const second = n.solve({ tasks: [task(2)] });
  await pause();
  // The second one waits for its turn.
  const FIRST = { mark: "pseudonymizable", untrusted: false };
  expect([seen, heard]).toEqual([[FIRST], [FIRST]]);
  release.resolve();
  await Promise.all([first, second]);
  expect(seen).toEqual([FIRST, { mark: "local_only", untrusted: true }]);
  leave();
  expect(beside.marks).toEqual(CLEAN);
});

test("C-04 C-19 without a word about it, engined counts for the launcher's children on Windows", async () => {
  const leave = childrenUp?.enter();
  let seen: unknown;
  const n = await node((r) => {
    seen = childrenUp?.marks;
    return plan(r);
  });
  n.put(1, "task", { effort_minutes: 30 }, { data_class: "local_only" });
  await n.solve({ tasks: [task(1)] });
  leave?.();
  expect(seen).toEqual(IS_WINDOWS ? { mark: "local_only", untrusted: false } : undefined);
});

test("C-08 random plans: honest ones are accepted, changed ones only when still right", async () => {
  const seen = { accepted: 0, refused: 0 };
  for (let seed = 0; seed < 40; seed++) {
    const rng = createRng(`solver-${seed}`);
    let answer: Plan | undefined;
    let honest: Plan | undefined;
    let request!: SolveRequest;
    const n = await node((r) => {
      request = r;
      honest = plan(r);
      return answer ?? honest;
    });
    const args = someArgs(rng, n.put);
    const out = await n.solve(args);
    if (!honest || wrong(request, honest)) continue; // a problem, or the greedy engine found no plan
    n.sent();
    expect(out).toMatchObject({ answer: { status: "plan" } });
    for (let k = 0; k < 8; k++) {
      answer = mutate(rng, request, honest);
      const bad = wrong(request, answer);
      const result = await n.solve(args);
      expect({ seed, k, plan: "answer" in result }).toEqual({ seed, k, plan: !bad });
      seen[bad ? "refused" : "accepted"]++;
    }
  }
  expect(seen.accepted).toBeGreaterThan(20);
  expect(seen.refused).toBeGreaterThan(50);
}, 30_000);
