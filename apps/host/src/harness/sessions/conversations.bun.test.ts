import { describe, expect, test } from "bun:test";
import type { LogEvent } from "@hn/spec-schema";
import {
  type Node as Base,
  type Frame,
  type Json,
  newId,
  READ,
  RUN,
  request,
  type SetupOptions,
  setup,
  stamp,
  type Wire,
  WRITE,
} from "../dispatch/setup.bun.test";
import { runProjector, Sessions } from "./index";

/** One hostd. `tamper` changes an event before it is stored. */
async function boot(
  options: SetupOptions = {},
  store?: Base["store"],
  tamper: (event: LogEvent) => LogEvent = (event) => event,
) {
  let sessions!: Sessions;
  let minutes = 0;
  const clock = () => ({
    now: Date.parse("2026-01-01T00:00:00Z") + 60_000 * minutes++,
    timeZone: "Etc/UTC",
  });
  const n = await setup(
    { clock, ...options },
    {
      ...(store && { store }),
      projectors: [runProjector],
      dispatch: (all, on) => {
        const append = (events: readonly LogEvent[]) => on.log.append(events.map(tamper));
        const log = { append } as typeof on.log;
        sessions = new Sessions({ ...on, log, stamp, dispatch: all });
        return sessions.dispatch;
      },
    },
  );
  return { ...n, sessions };
}
type Node = Awaited<ReturnType<typeof boot>>;
/** hostd stops without a word, and starts again on the same database. */
async function crash(n: Node) {
  const next = await boot({}, n.store);
  next.sessions.recover();
  return next;
}

type Over = Parameters<typeof request>[0];
/** A question of a conversation, or of a new one. The user typed it, unless said otherwise. */
const question = (conversation: string | null, over: Over = {}, typed = true) =>
  request({ conversation, ...(typed && { briefTrusted: true as const }), ...over });
const begin = (n: Node, conversation: string | null, over: Over = {}) =>
  n.connect().start(question(conversation, over));
type Run = Awaited<ReturnType<typeof begin>>;
async function finish(wire: Wire, handle: string, summary?: string) {
  const params = { handle, outcome: "completed", ...(summary && { summary }) };
  wire.post("run.finish", params);
  expect(await wire.answer()).toEqual({ status: "ack" });
}
/** One question and its answer. */
async function turn(
  n: Node,
  conversation: string | null,
  over: Over = {},
  summary = "Noted.",
  typed = true,
) {
  const wire = n.connect();
  const run = await wire.start(question(conversation, over, typed));
  await finish(wire, run.handle, summary);
  return run;
}
const askedAt = (run: Run): string => (run.params as Frame).started.at;
const earlierOf = (run: Run) => (run.params as Frame).earlier;
const events = (n: Node): LogEvent[] =>
  n.store.all("SELECT body FROM event ORDER BY seq").map((r) => JSON.parse(String(r.body)));
const started = (n: Node, runId: string) =>
  events(n).find((e) => e.kind === "run.started" && e.entity_ref.id === runId) as LogEvent;
const markOf = (n: Node, runId: string) => n.dispatch.record(runId)?.mark;
/** A tool whose result has this class. */
const reads = (dataClass: string): SetupOptions => ({
  tools: {
    [READ]: {
      dataClass,
      run: async () => ({ status: "ok", content: {}, dataClass, trusted: true }),
    },
  },
});

describe("a conversation", () => {
  test("C-10 C-11 its next run gets the earlier turns, oldest first; other runs and subagents get none", async () => {
    const n = await boot();
    const first = await turn(n, null, { brief: "first question" }, "first answer");
    const id = first.runId;
    const second = await turn(n, id, { brief: "second question" }, "");
    expect(earlierOf(second)).toEqual({
      turns: [{ asked_at: askedAt(first), question: "first question", answer: "first answer" }],
      left_out: 0,
    });
    // One that the host ended has no answer either.
    const third = await begin(n, id, { brief: "third question" });
    n.dispatch.expire(third.runId);

    const wire = n.connect();
    const now = await wire.start(question(id));
    expect(earlierOf(now).turns.slice(1)).toEqual([
      { asked_at: askedAt(second), question: "second question" },
      { asked_at: askedAt(third), question: "third question" },
    ]);
    expect(n.dispatch.record(now.runId)).toMatchObject({ conversation: id });
    // A subagent has neither, even when somebody names one.
    const child = await wire.start(request({ parentId: now.runId, conversation: id }));
    expect(earlierOf(child)).toBeUndefined();
    expect(n.dispatch.record(child.runId)).not.toHaveProperty("conversation");
    expect(started(n, child.runId).payload).not.toHaveProperty("turn");

    const alone = await n.running();
    expect(earlierOf(alone)).toBeUndefined();
    expect(n.dispatch.record(alone.runId)).not.toHaveProperty("conversation");
    expect(started(n, alone.runId).payload).not.toHaveProperty("turn");
    const fresh = await begin(n, null);
    expect(earlierOf(fresh)).toBeUndefined();
    expect(started(n, fresh.runId).payload).toMatchObject({
      record: { conversation: fresh.runId },
      turn: { typed: true, data_class: "shareable" },
    });
  });

  test("the oldest turns that do not fit are left out and counted", async () => {
    const n = await boot();
    const big = (letter: string) => [letter.repeat(1500), letter.repeat(1500)] as const;
    const first = await turn(n, null, { brief: "short" }, "short");
    for (const [brief, summary] of [["old", "old"], big("b"), big("c"), big("d")] as const) {
      await turn(n, first.runId, { brief }, summary);
    }
    const now = await begin(n, first.runId);
    // The two newest make 6000 of the 8000 characters. What is older than the first that does not fit stays out.
    expect(earlierOf(now).turns.map((t: Json) => t.question)).toEqual([big("c")[0], big("d")[0]]);
    expect(earlierOf(now).left_out).toBe(3);
  });

  test("a long question and a long answer are cut", async () => {
    const n = await boot();
    const first = await turn(n, null, { brief: "q".repeat(3000) }, "a".repeat(3000));
    const [{ question, answer }] = earlierOf(await begin(n, first.runId)).turns;
    for (const [text, letter] of [
      [question, "q"],
      [answer, "a"],
    ] as const) {
      expect(text).toStartWith(letter.repeat(1900));
      expect(text).toEndWith(" […]");
      expect(text.length).toBeLessThanOrEqual(2004);
    }
  });

  test("C-04 canary: neither an answer nor a question above the limit is sent again", async () => {
    const n = await boot(reads("local_only"));
    const wire = n.connect();
    const first = await wire.start(question(null, { brief: "harmless question" }));
    await wire.call(first.handle, READ);
    expect(markOf(n, first.runId)).toBe("local_only");
    await finish(wire, first.handle, "canary-answer");
    const id = first.runId;
    await turn(n, id, { brief: "canary-question", briefClass: "local_only" }, "canary-second");

    const next = n.connect();
    const now = await next.start(question(id));
    expect(earlierOf(now)).toEqual({
      turns: [{ asked_at: askedAt(first), question: "harmless question" }],
      // What the class drops is not counted.
      left_out: 0,
    });
    expect(Buffer.concat(next.received).toString()).not.toContain("canary");
    expect(markOf(n, now.runId)).toBe("shareable");
    // Only the user hears of it.
    expect(n.sessions.isEarlierWithheld(now.runId)).toBe(true);
    expect(Buffer.concat(next.received).toString()).not.toContain("ithheld");
  });

  test("C-04 hostd knows for the last run whether its model may not see an earlier question or answer", async () => {
    const n = await boot(reads("local_only"));
    const isWithheld = async (conversation: string | null) =>
      n.sessions.isEarlierWithheld((await turn(n, conversation)).runId);
    const open = await turn(n, null);
    expect(n.sessions.isEarlierWithheld(open.runId)).toBe(false);
    // Left out because it does not fit, and not because of its class.
    for (const _ of [1, 2, 3]) {
      await turn(n, open.runId, { brief: "b".repeat(1500) }, "b".repeat(1500));
    }
    const now = await begin(n, open.runId);
    expect(earlierOf(now).left_out).toBeGreaterThan(0);
    expect(n.sessions.isEarlierWithheld(now.runId)).toBe(false);

    const asked = await turn(n, null, { briefClass: "local_only" });
    expect(await isWithheld(asked.runId)).toBe(true);
    // A private run without an answer leaves nothing out.
    const wire = n.connect();
    const silent = await wire.start(question(null));
    await wire.call(silent.handle, READ);
    await finish(wire, silent.handle);
    expect(await isWithheld(silent.runId)).toBe(false);
    expect(n.sessions.isEarlierWithheld(asked.runId)).toBeUndefined();
  });

  test("C-04 C-19 what the earlier run had seen and read counts for the next one", async () => {
    const n = await boot(reads("pseudonymizable"));
    const wire = n.connect();
    const first = await wire.start(question(null));
    await wire.call(first.handle, READ);
    await finish(wire, first.handle, "synthetic answer");
    const clean = await begin(n, first.runId);
    expect(markOf(n, clean.runId)).toBe("pseudonymizable");
    expect(n.dispatch.record(clean.runId)?.untrusted).toBe(false);

    // Nobody typed the question, with an answer and without one.
    for (const summary of ["synthetic answer", ""]) {
      const before = await turn(n, null, {}, summary, false);
      const now = await begin(n, before.runId);
      expect(n.dispatch.record(now.runId)?.untrusted).toBe(true);
    }
    const tool = await boot();
    const reading = tool.connect();
    const one = await reading.start(question(null));
    await reading.call(one.handle, READ);
    await finish(reading, one.handle, "synthetic answer");
    const two = await begin(tool, one.runId);
    expect(tool.dispatch.record(two.runId)?.untrusted).toBe(true);
  });

  test("C-04 a class that only a subagent has read counts for the answer", async () => {
    const n = await boot(reads("local_only"));
    const wire = n.connect();
    const first = await wire.start(question(null, { brief: "harmless question" }));
    const child = await wire.start(request({ parentId: first.runId }));
    await wire.call(child.handle, READ);
    await finish(wire, child.handle, "canary-found");
    await finish(wire, first.handle, "canary-answer");
    const [turn, ...more] = earlierOf(await begin(n, first.runId)).turns;
    expect(turn).toEqual({ asked_at: askedAt(first), question: "harmless question" });
    expect(more).toEqual([]);
  });

  test("C-04 a resume filters again, with the routing of that moment", async () => {
    const n = await boot(reads("pseudonymizable"));
    const wire = n.connect();
    const first = await wire.start(question(null, { brief: "harmless question" }));
    await wire.call(first.handle, READ);
    await finish(wire, first.handle, "canary-answer");
    const second = await wire.start(question(first.runId));
    expect(earlierOf(second).turns[0].answer).toBe("canary-answer");
    const asked = await wire.call(second.handle, WRITE);
    expect(await wire.pause(second.handle)).toEqual({ status: "ack" });

    const routing = structuredClone(RUN.routing);
    for (const tier of Object.values<Json>(routing.tiers)) tier.maxDataClass = "shareable";
    for (const job of Object.values<Json>(routing.jobs)) job.maxDataClass = "shareable";
    const next = await boot({ egress: { routing } }, n.store);
    next.sessions.recover();
    next.approvals.decide(asked.approval_id, "approved");
    const resumed = next.connect();
    const sent = await resumed.accept(next.sessions.resume(resumed.conn, second.runId));
    expect(sent.earlier.turns).toEqual([
      { asked_at: askedAt(first), question: "harmless question" },
    ]);
    expect(n.sessions.isEarlierWithheld(second.runId)).toBe(false);
    expect(next.sessions.isEarlierWithheld(second.runId)).toBe(true);
  });

  test("its order is the order of the questions, also when the clock went back", async () => {
    const ids = Array.from({ length: 6 }, newId).sort();
    // Each id sorts before the one that hostd made before it.
    const n = await boot({ newId: () => ids.pop() as string });
    const { conversations } = n.sessions;
    const other = await turn(n, null, { brief: "other" });
    const a = await turn(n, null, { brief: "one" });
    const b = await turn(n, a.runId, { brief: "two" });
    expect(b.runId < a.runId && a.runId < other.runId).toBe(true);
    expect(conversations.list().map((c) => c.id)).toEqual([a.runId, other.runId]);
    expect(conversations.turns(a.runId).map((t) => t.runId)).toEqual([b.runId, a.runId]);
    const now = await begin(n, a.runId);
    expect(earlierOf(now).turns.map((t: Json) => t.question)).toEqual(["one", "two"]);
  });

  test("it survives a restart and a resume, and replays to the same state", async () => {
    const n = await boot();
    const first = await turn(n, null, { brief: "first question" }, "first answer");
    const wire = n.connect();
    const second = await wire.start(question(first.runId));
    const asked = await wire.call(second.handle, WRITE);
    expect(await wire.pause(second.handle)).toEqual({ status: "ack" });

    const next = await crash(n);
    next.approvals.decide(asked.approval_id, "approved");
    const resumed = next.connect();
    const sent = await resumed.accept(next.sessions.resume(resumed.conn, second.runId));
    expect(sent.earlier).toEqual(earlierOf(second));
    await finish(resumed, sent.handle, "second answer");
    const hash = next.log.stateHash();
    expect(next.log.replay()).toBe(hash);
    const third = await begin(next, first.runId);
    expect(earlierOf(third).turns).toMatchObject([
      { question: "first question", answer: "first answer" },
      { answer: "second answer" },
    ]);
  });

  test("lists by the latest question, and gives the turns newest first", async () => {
    const n = await boot();
    const { conversations } = n.sessions;
    const a = await turn(n, null, { brief: "a one" }, "answer");
    const b = await turn(n, null, { brief: "b one" }, "Noted.", false);
    const again = await begin(n, a.runId, { brief: "a two" });
    expect(conversations.list()).toEqual([
      {
        id: a.runId,
        startedAt: askedAt(a),
        lastAt: askedAt(again),
        firstQuestion: { text: "a one", typed: true },
      },
      {
        id: b.runId,
        startedAt: askedAt(b),
        lastAt: askedAt(b),
        firstQuestion: { text: "b one", typed: false },
      },
    ]);
    expect(conversations.turns(a.runId)).toEqual([
      {
        runId: again.runId,
        askedAt: askedAt(again),
        question: { text: "a two", typed: true },
        end: null,
        mark: "shareable",
        untrusted: false,
      },
      {
        runId: a.runId,
        askedAt: askedAt(a),
        question: { text: "a one", typed: true },
        end: { by: "agent", outcome: "completed", summary: "answer" },
        mark: "shareable",
        untrusted: false,
      },
    ]);
    expect(conversations.openRun(a.runId)).toBe(again.runId);
    expect(conversations.openRun(b.runId)).toBeUndefined();
    expect(conversations.turns(newId())).toEqual([]);
  });

  test("a deleted one is gone, is not sent again and cannot be continued", async () => {
    const n = await boot();
    const { conversations } = n.sessions;
    const first = await turn(n, null);
    conversations.delete(first.runId);
    expect(events(n).at(-1)).toMatchObject({
      kind: "conversation.deleted",
      entity_ref: { type: "conversation", id: first.runId },
      trust: "user",
      data_class: "local_only",
      payload: {},
    });
    expect(conversations.list()).toEqual([]);
    expect(conversations.turns(first.runId)).toEqual([]);
    expect(n.store.all("SELECT * FROM conversation_turn")).toEqual([]);
    const hash = n.log.stateHash();
    expect(n.log.replay()).toBe(hash);
    const next = await crash(n);
    expect(next.sessions.conversations.list()).toEqual([]);
    await expect(begin(next, first.runId)).rejects.toMatchObject({ code: "session.invalid_event" });
  });

  test("refuses to go on with, or delete, what is unknown or has a run that has not ended", async () => {
    const n = await boot();
    const refused = { code: "session.invalid_event" };
    const open = await begin(n, null);
    await expect(begin(n, open.runId)).rejects.toMatchObject(refused);
    expect(() => n.sessions.conversations.delete(open.runId)).toThrow("session.invalid_event");
    await expect(begin(n, newId())).rejects.toMatchObject(refused);
    expect(() => n.sessions.conversations.delete(newId())).toThrow("session.invalid_event");
    expect(n.dispatch.size).toBe(1);
  });

  test.each(["turn", "conversation"])("a run.started without its %s is refused", async (lost) => {
    const n = await boot({}, undefined, (event) => {
      if (event.kind !== "run.started") return event;
      const { turn, ...payload } = event.payload as Json;
      const { conversation, ...record } = payload.record as Json;
      const kept = lost === "turn" ? { record: { ...record, conversation } } : { record, turn };
      return { ...event, payload: { ...payload, ...kept } };
    });
    await expect(begin(n, null)).rejects.toMatchObject({ code: "session.invalid_event" });
  });
});
