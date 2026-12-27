import { describe, expect, test } from "bun:test";
import type { LogEvent } from "@hn/spec-schema";
import type { Row } from "../../store";
import {
  ARGS,
  type Node as Base,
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
import { toRecord } from "./projector";

/** `run.started` as an earlier build wrote it: the record has no definition and no start (C-17). */
const asOld = (event: LogEvent): LogEvent => {
  if (event.kind !== "run.started") return event;
  const { definition: _, started: __, ...record } = event.payload.record as Json;
  return { ...event, payload: { ...event.payload, record } };
};

/**
 * One hostd. `down.on` makes Sessions unable to stamp an event, so that nothing of a run can be stored. An `old` one
 * stores its runs as an earlier build did.
 */
async function boot(options: SetupOptions = {}, store?: Base["store"], old = false) {
  const down = { on: false };
  let sessions!: Sessions;
  const n = await setup(options, {
    ...(store && { store }),
    projectors: [runProjector],
    dispatch: (all, on) => {
      const at = () => {
        if (down.on) throw new Error("synthetic disk failure");
        return stamp();
      };
      const append = (events: readonly LogEvent[]) => on.log.append(events.map(asOld));
      const log = old ? ({ append } as typeof on.log) : on.log;
      sessions = new Sessions({ ...on, log, stamp: at, dispatch: all });
      return sessions.dispatch;
    },
  });
  return { ...n, sessions, down };
}
type Node = Awaited<ReturnType<typeof boot>>;
type Run = { wire: Wire; runId: string; handle: string };
/** hostd stops without a word, and starts again on the same database. */
async function crash(n: Node) {
  const next = await boot({}, n.store);
  const { restored, lost } = next.sessions.recover();
  return { next, restored: restored.sort(), lost: lost.sort() };
}

async function ask({ wire, handle }: Run, title = "Synthetic note") {
  const result = await wire.call(handle, WRITE, { title });
  expect(result.status).toBe("interrupted");
  return result.approval_id as string;
}
async function pause({ wire, handle }: Run, state = "synthetic state") {
  expect(await wire.pause(handle, state)).toEqual({ status: "ack" });
}
/** A run that waits for one approval. */
async function waitingRun(n: Node, state?: string) {
  const run = await n.running();
  const id = await ask(run);
  await pause(run, state);
  return { ...run, id };
}
const child = (parent: Run, maxBudget = 1) =>
  parent.wire
    .start(request({ parentId: parent.runId }, { maxBudget }))
    .then((c) => ({ ...c, wire: parent.wire }));
/** Resumes through Sessions and gives the new handle's run and what agentd was sent. */
async function deliver(n: Node, runId: string, wire = n.connect()) {
  const sent = await wire.accept(n.sessions.resume(wire.conn, runId));
  return { wire, runId, handle: sent.handle as string, sent };
}
async function use(run: Run, id: string) {
  expect((await run.wire.call(run.handle, WRITE, ARGS, id)).status).toBe("ok");
}
const stateOf = (n: Node, id: string): string | undefined => n.approvals.get(id)?.state;
const states = (n: Node) => n.store.all("SELECT run_id, state FROM run_state");
const events = (n: Node): LogEvent[] =>
  n.store.all("SELECT body FROM event ORDER BY seq").map((r) => JSON.parse(String(r.body)));
const eventsOf = (n: Node, runId: string) =>
  events(n).filter((e) => e.entity_ref.type === "run" && e.entity_ref.id === runId);
const sorted = (...ids: string[]) => ids.sort();

describe("restart", () => {
  test("a paused run comes back with its record, and resumes with state and decision", async () => {
    const n = await boot();
    const run = await n.running({}, { briefClass: "pseudonymizable" });
    await n.model(run.wire, run.handle);
    await run.wire.call(run.handle, READ);
    const asked = await run.wire.call(run.handle, WRITE);
    await pause(run, "synthetic opaque state");
    const record = n.dispatch.record(run.runId);

    const { next, restored, lost } = await crash(n);
    expect([restored, lost]).toEqual([[run.runId], []]);
    expect(next.dispatch.record(run.runId)).toEqual(record as NonNullable<typeof record>);
    expect(next.sessions.waiting()).toEqual([]);
    next.approvals.decide(asked.approval_id, "approved");
    expect(next.sessions.waiting()).toEqual([run.runId]);
    const resumed = await deliver(next, run.runId);
    expect(resumed.sent).toMatchObject({
      run_id: run.runId,
      state: "synthetic opaque state",
      approval_id: asked.approval_id,
      call_hash: asked.call_hash,
      decision: "approved",
    });
    expect(next.sessions.waiting()).toEqual([]);
    await use(resumed, asked.approval_id);
  });

  test("the definition of a run survives a restart, and resumes it", async () => {
    const n = await boot();
    const hash = n.registry.get(n.planner)?.content_hash as string;
    const run = await waitingRun(n);
    expect(n.dispatch.record(run.runId)?.definition).toBe(hash);
    expect(JSON.stringify(eventsOf(n, run.runId)[0])).toContain(hash);

    const { next } = await crash(n);
    expect(next.dispatch.record(run.runId)?.definition).toBe(hash);
    next.approvals.decide(run.id, "approved");
    const { sent } = await deliver(next, run.runId);
    expect(sent).toMatchObject({ instructions: RUN.instructions, job: "main_agent" });
  });

  test("the start of a run survives a restart and a replay, whatever the clock says then", async () => {
    const start = { at: "2026-12-27T21:39:05+05:30", time_zone: "Asia/Colombo" };
    const clock = () => ({ now: Date.parse(start.at), timeZone: start.time_zone });
    const n = await boot({ clock });
    const run = await waitingRun(n);
    const hash = n.log.stateHash();
    expect(n.log.replay()).toBe(hash);

    const { next } = await crash(n);
    expect(next.dispatch.record(run.runId)?.started).toEqual(start);
    next.approvals.decide(run.id, "approved");
    expect((await deliver(next, run.runId)).sent.started).toEqual(start);
  });

  test("C-12 an agent changed while hostd was down ends the run and closes its approvals", async () => {
    const n = await boot();
    const run = await n.running();
    const decided = await ask(run);
    const open = await ask(run, "Another synthetic note");
    await pause(run);
    n.agent("day_planner", "You plan other synthetic days.", { version: "1.1.0" });

    const { next, restored } = await crash(n);
    expect(restored).toEqual([run.runId]);
    next.approvals.decide(decided, "approved");
    const wire = next.connect();
    const sent = next.sessions.resume(wire.conn, run.runId).then(
      () => "accepted",
      (e: { code: string }) => e.code,
    );
    const late = wire.hostRequest().then(
      () => "sent",
      () => "closed",
    );
    expect(await Promise.race([sent, late])).toBe("dispatch.agent_changed");
    expect(wire.received).toEqual([]);
    expect([decided, open].map((id) => stateOf(next, id))).toEqual(["closed", "closed"]);
    expect(next.ended.map(([id]) => id)).toEqual([run.runId]);
    const kinds = eventsOf(next, run.runId).map((e) => e.kind);
    expect(kinds).toEqual(["run.started", "run.paused", "run.ended"]);
    expect(states(next)).toEqual([]);
    expect(next.sessions.waiting()).toEqual([]);
    expect(await crash(next)).toMatchObject({ restored: [], lost: [] });
  });

  test("C-17 a paused run of an old log comes back, and ends as changed on resume", async () => {
    const n = await boot({}, undefined, true);
    const run = await waitingRun(n);

    const { next, restored } = await crash(n);
    expect(restored).toEqual([run.runId]);
    expect(next.dispatch.record(run.runId)?.definition).toBe("");
    const hash = next.log.stateHash();
    expect(next.log.replay()).toBe(hash);
    next.approvals.decide(run.id, "approved");
    const wire = next.connect();
    const sent = next.sessions.resume(wire.conn, run.runId);
    await expect(sent).rejects.toMatchObject({ code: "dispatch.agent_changed" });
    expect(wire.received).toEqual([]);
    expect(stateOf(next, run.id)).toBe("closed");
    expect(next.ended.map(([id]) => id)).toEqual([run.runId]);
  });

  test("C-12 a changed parent ends with its paused child, and their approvals close", async () => {
    const n = await boot();
    n.agent("researcher", "You find synthetic facts.");
    const parent = await n.running();
    const started = await parent.wire.start(
      request({ parentId: parent.runId, agent: "researcher" }),
    );
    const sub = { ...started, wire: parent.wire };
    const below = await ask(sub);
    await pause(sub);
    const above = await ask(parent);
    await pause(parent);
    n.agent("day_planner", "You plan other synthetic days.", { version: "1.1.0" });
    n.approvals.decide(above, "approved");

    const wire = n.connect();
    const sent = n.sessions.resume(wire.conn, parent.runId);
    await expect(sent).rejects.toMatchObject({ code: "dispatch.agent_changed" });
    expect(wire.received).toEqual([]);
    expect([above, below].map((id) => stateOf(n, id))).toEqual(["closed", "closed"]);
    expect(n.ended.map(([id]) => id).sort()).toEqual(sorted(parent.runId, sub.runId));
    expect(n.dispatch.size).toBe(0);
    expect(states(n)).toEqual([]);
    expect(await crash(n)).toMatchObject({ restored: [], lost: [] });
  });

  test("C-11 a paused parent and child come back, and the child spends against it", async () => {
    const n = await boot();
    const parent = await n.running();
    const sub = await child(parent);
    await ask(sub);
    await pause(sub);
    await ask(parent);
    await pause(parent);
    const records = [parent, sub].map((r) => n.dispatch.record(r.runId));

    const { next, restored } = await crash(n);
    expect(restored).toEqual(sorted(parent.runId, sub.runId));
    expect([parent, sub].map((r) => next.dispatch.record(r.runId))).toEqual(records);
    expect(next.dispatch.record(sub.runId)?.parentId).toBe(parent.runId);
    next.dispatch.spend(sub.runId, { turns: 1, cost: 0.5 });
    expect(next.dispatch.record(parent.runId)?.spent).toBe(0.5);
  });

  /** A paused parent and its paused subagent after a restart, where nobody waits for the subagent any more. */
  async function orphaned(tier: "small" | "local" = "small") {
    const n = await boot();
    const parent = await n.running({}, { tier, briefTrusted: true });
    const sub = await child(parent);
    const [below, above] = [await ask(sub), await ask(parent)];
    await pause(sub);
    await pause(parent);
    const { next } = await crash(n);
    for (const id of [below, above]) next.approvals.decide(id, "approved");
    return { next, parent, sub, below };
  }

  test.each<[string, boolean, (n: Node, sub: Run) => unknown]>([
    ["has finished", true, (_, sub) => sub.wire.finish(sub.handle)],
    ["has finished, before the parent goes on", false, (_, sub) => sub.wire.finish(sub.handle)],
    ["was ended by the host", true, (n, sub) => n.dispatch.expire(sub.runId)],
  ])(
    "C-04 C-19 what a subagent saw after a restart counts for its parent when it %s",
    async (_, goesOn, end) => {
      const { next, parent, sub, below } = await orphaned();
      const wire = next.connect();
      const again = await deliver(next, sub.runId, wire);
      if (goesOn) await deliver(next, parent.runId, wire);
      const seen = { mark: "local_only", untrusted: true };
      // The approved call wrote to a local_only tool.
      await use(again, below);
      await end(next, again);
      expect(next.dispatch.record(parent.runId)).toMatchObject(seen);
      // It is stored with the end of the subagent, so no crash can come between the two.
      const row = next.store.get("SELECT mark, untrusted FROM run WHERE id = ?", parent.runId);
      expect(row).toMatchObject({ mark: "local_only", untrusted: 1 });
    },
  );

  test("C-04 a paused parent ends when what its subagent saw cannot be stored", async () => {
    const n = await boot();
    const parent = await n.running();
    const sub = await child(parent);
    const id = await ask(sub);
    n.approvals.decide(id, "approved");
    await ask(parent);
    await pause(parent);
    await use(sub, id);
    n.down.on = true;
    n.dispatch.expire(sub.runId);
    expect(n.dispatch.size).toBe(0);
    expect(n.finals.map(({ mark }) => mark)).toEqual(["local_only", "local_only"]);
  });

  test("C-04 a subagent of a local run stays local after a restart, and is told so", async () => {
    const { next, sub } = await orphaned("local");
    expect(next.dispatch.record(sub.runId)?.tier).toBe("local");
    expect((await deliver(next, sub.runId)).sent.tier).toBe("local");
  });

  test.each(["paused", "refused again by agentd"])(
    "C-11 what an open call of a run costs is stored when it is %s",
    async (how) => {
      const egress: NonNullable<SetupOptions["egress"]> = {
        llm: (sent, calling) => {
          const charge = calling.run(sent.headers.get("x-hn-run") ?? "")?.begin(true);
          return new Promise((resolve) => {
            sent.signal.addEventListener("abort", () => {
              charge?.(0.25);
              resolve(new Response(null, { status: 502 }));
            });
          });
        },
      };
      const n = await boot({ egress });
      const open = ({ wire, handle }: Run) => {
        const chat = { job: "main_agent", tier: "small", body: "{}" };
        wire.post("model.call", { handle, call_id: newId(), ...chat });
      };
      let run: Run = await n.running();
      const id = await ask(run);
      if (how === "paused") open(run);
      // Nothing can be stored after the pause itself.
      const { append } = n.log;
      const only = (kind: string) => {
        n.log.append = (batch) => {
          const count = append.call(n.log, batch);
          if (batch[0]?.kind === kind) n.down.on = true;
          return count;
        };
      };
      if (how === "paused") only("run.paused");
      await pause(run);
      if (how !== "paused") {
        n.approvals.decide(id, "approved");
        const resumed = n.sessions.resume(run.wire.conn, run.runId);
        const { id: frame, params } = await run.wire.hostRequest();
        run = { ...run, handle: params.handle };
        open(run);
        only("run.returned");
        const error = { code: -32603, message: "Internal error", hn_code: "IPC_INTERNAL" };
        run.wire.send({ jsonrpc: "2.0", id: frame, error });
        await expect(resumed).rejects.toThrow();
      }
      const { next, restored } = await crash(n);
      expect(restored).toEqual([run.runId]);
      expect(next.dispatch.record(run.runId)?.spent).toBe(0.25);
    },
  );

  test.each([
    ["paused after the parent, keeps what it spent", true, 0.25],
    ["was running, takes all it had left", false, 0.5],
  ])("C-11 a subagent that %s", async (_name, pauses, spent) => {
    const n = await boot();
    const parent = await n.running();
    const sub = await child(parent, 0.5);
    await ask(parent);
    await pause(parent);
    await n.model(sub.wire, sub.handle);
    const id = await ask(sub);
    if (pauses) await pause(sub);

    const { next, lost } = await crash(n);
    expect(lost).toEqual(pauses ? [] : [sub.runId]);
    expect(next.dispatch.record(parent.runId)?.spent).toBe(spent);
    expect(stateOf(next, id)).toBe(pauses ? "pending" : "closed");
  });

  test("C-11 a paused child whose parent was running is lost, not orphaned", async () => {
    const n = await boot();
    const parent = await n.running();
    const sub = await child(parent);
    const id = await ask(sub);
    await pause(sub);
    const { next, restored, lost } = await crash(n);
    expect([restored, lost]).toEqual([[], sorted(parent.runId, sub.runId)]);
    expect(next.dispatch.record(sub.runId)).toBeUndefined();
    expect(stateOf(next, id)).toBe("closed");
  });

  test("a run resumed before is running, so it is lost and never resumed twice", async () => {
    const n = await boot();
    const run = await waitingRun(n);
    n.approvals.decide(run.id, "approved");
    const again = await deliver(n, run.runId, run.wire);
    const second = await ask(again, "Another synthetic note");

    const { next, restored, lost } = await crash(n);
    expect([restored, lost]).toEqual([[], [run.runId]]);
    expect([run.id, second].map((id) => stateOf(next, id))).toEqual(["closed", "closed"]);
    expect(next.approvals.pending()).toEqual([]);
    expect(states(next)).toEqual([]);
    expect(await crash(next)).toMatchObject({ restored: [], lost: [] });
  });

  /** Every run that comes back after a crash is what it was before. */
  async function expectKept(n: Node, runs: Run[]) {
    const records = runs.map((r) => n.dispatch.record(r.runId));
    const { next, restored } = await crash(n);
    expect(restored).toEqual(sorted(...runs.map((r) => r.runId)));
    expect(runs.map((r) => next.dispatch.record(r.runId))).toEqual(records);
    return records;
  }

  test("C-11 C-19 what a run did before agentd refused its resume is kept", async () => {
    const n = await boot();
    const run = await n.running({}, { briefTrusted: true });
    const id = await ask(run);
    await pause(run);
    n.approvals.decide(id, "rejected");
    const sent = n.sessions.resume(run.wire.conn, run.runId);
    const { id: asked, params } = await run.wire.hostRequest();
    await n.model(run.wire, params.handle);
    await run.wire.call(params.handle, READ);
    run.wire.send({ jsonrpc: "2.0", id: asked, error: { code: -32603, message: "Synthetic" } });
    await expect(sent).rejects.toMatchObject({ code: "dispatch.refused" });
    const [record] = await expectKept(n, [run]);
    expect(record).toMatchObject({ turns: 1, spent: 0.25, untrusted: true });
  });

  test("C-11 C-19 what arrives after run.pause is kept, also for a paused parent", async () => {
    const slow = Promise.withResolvers<Json>();
    const n = await boot({ tools: { [READ]: { run: () => slow.promise } } });
    const parent = await n.running({}, { briefTrusted: true });
    const sub = await child(parent);
    await ask(parent);
    await ask(sub);
    const charge = (await n.gate(sub.wire, sub.handle)).begin(true);
    sub.wire.post("tool.call", { handle: sub.handle, call_id: newId(), tool: READ, args: {} }, 900);
    await pause(parent);
    await pause(sub);
    // The call that was open when both paused.
    charge?.(0.25);
    slow.resolve({ status: "ok", content: "synthetic", dataClass: "local_only" });
    expect((await sub.wire.answer()).status).toBe("ok");
    n.dispatch.spend(parent.runId, { turns: 1, cost: 0.125 });
    const [first, second] = await expectKept(n, [parent, sub]);
    // One turn is the start of the subagent.
    expect(first).toMatchObject({ turns: 2, spent: 0.375 });
    expect(second).toMatchObject({ turns: 1, spent: 0.25, untrusted: true });
  });

  test("a paused run cannot fill the log: it may make no request, and run.usage is nothing", async () => {
    const n = await boot();
    const run = await n.running();
    const calling = await n.gate(run.wire, run.handle);
    await ask(run);
    await pause(run);
    for (let i = 0; i < 50; i++) {
      run.wire.usage(run.handle);
      expect(calling.begin(true)).toBeUndefined();
    }
    await run.wire.call(run.handle, READ);
    expect(eventsOf(n, run.runId).length).toBeLessThan(10);
    expect(n.dispatch.record(run.runId)).toMatchObject({ turns: 0, spent: 0 });
  });

  /** A subagent with these limits under a paused parent, with a model request that is not over yet. */
  async function openUnderPaused(n: Node, limit: Json) {
    const parent = await n.running({ maxBudget: 5 });
    const started = await parent.wire.start(request({ parentId: parent.runId }, limit));
    const sub = { ...started, wire: parent.wire };
    const calling = await n.gate(sub.wire, sub.handle);
    return { parent, sub, calling };
  }

  test.each([true, false])(
    "C-11 a child over its budget cannot hide spending (paused: %p)",
    async (pauses) => {
      const n = await boot();
      const { parent, sub, calling } = await openUnderPaused(n, { maxBudget: 0.25 });
      const charges = [calling.begin(true), calling.begin(true), calling.begin(true)];
      await ask(parent);
      await pause(parent);
      await ask(sub);
      if (pauses) await pause(sub);
      for (const charge of charges) charge?.(0.25);
      expect((await sub.wire.call(sub.handle, READ)).code).toBe("handle_expired");
      const [record] = await expectKept(n, [parent]);
      expect(record?.spent).toBe(0.75);
    },
  );

  test.each([true, false])(
    "C-11 a child out of turns cannot hide its open request (paused: %p)",
    async (pauses) => {
      const n = await boot();
      const { parent, sub, calling } = await openUnderPaused(n, { maxTurns: 1 });
      const charge = calling.begin(true);
      expect(calling.begin(true)).toBeUndefined();
      await ask(parent);
      await pause(parent);
      if (pauses) {
        await ask(sub);
        await pause(sub);
      }
      n.dispatch.expire(sub.runId);
      charge?.(0.25);
      const [record] = await expectKept(n, [parent]);
      expect(record?.spent).toBe(0.25);
    },
  );

  test("a run whose charge cannot be stored after run.pause ends", async () => {
    const faults: unknown[] = [];
    const n = await boot({ onFault: (error) => faults.push(error) });
    const run = await n.running();
    const charge = (await n.gate(run.wire, run.handle)).begin(true);
    await ask(run);
    await pause(run);
    n.down.on = true;
    charge?.(0.25);
    expect((await run.wire.call(run.handle, READ)).code).toBe("handle_expired");
    expect(n.dispatch.record(run.runId)).toBeUndefined();
    expect(faults.length).toBeGreaterThan(0);
  });

  test("a resume past Sessions is stored too, so the run is lost and not resumed twice", async () => {
    const n = await boot();
    const run = await waitingRun(n);
    await expect(run.wire.resume(run.runId, run.id)).rejects.toThrow("session.invalid_event");
    n.approvals.decide(run.id, "approved");
    await run.wire.resume(run.runId, run.id);
    expect(await crash(n)).toMatchObject({ restored: [], lost: [run.runId] });
  });

  test("recover is refused once there are runs", async () => {
    const n = await boot();
    const run = await n.running();
    expect(() => n.sessions.recover()).toThrow("session.in_use");
    expect((await run.wire.call(run.handle, READ)).status).toBe("ok");
  });

  test.each(["never paused", "without its state row", "with a resume unanswered"])(
    "a run %s is lost and its approval closed",
    async (how) => {
      const n = await boot();
      const run = await n.running();
      const id = await ask(run);
      if (how !== "never paused") await pause(run);
      if (how === "without its state row") n.store.run("DELETE FROM run_state");
      if (how === "with a resume unanswered") {
        n.approvals.decide(id, "approved");
        void n.sessions.resume(run.wire.conn, run.runId);
        await run.wire.hostRequest();
      }
      const { next, restored, lost } = await crash(n);
      expect([restored, lost]).toEqual([[], [run.runId]]);
      expect(stateOf(next, id)).toBe("closed");
      expect(() => next.approvals.decide(id, "approved")).toThrow("approval.not_pending");
    },
  );
});

describe("the run of a question", () => {
  test("C-10 rootOf gives the outermost ancestor, and a run without one, or unknown, itself", async () => {
    const n = await boot();
    const root = await n.running();
    const below = await child(root);
    expect(n.sessions.rootOf(below.runId)).toBe(root.runId);
    expect(n.sessions.rootOf(root.runId)).toBe(root.runId);
    const unknown = newId();
    expect(n.sessions.rootOf(unknown)).toBe(unknown);
  });
});

describe("pause and resume", () => {
  const nothing: [string, (n: Node, run: Run) => Promise<Run>][] = [
    ["no call was interrupted", async (_n, run) => run],
    ["only another run waits", (n, run) => waitingRun(n).then(() => run)],
    [
      "the only approval is used",
      async (n, run) => {
        const id = await ask(run);
        n.approvals.decide(id, "approved");
        await use(run, id);
        return run;
      },
    ],
    [
      "the only decision was delivered",
      async (n, run) => {
        const id = await ask(run);
        await pause(run);
        n.approvals.decide(id, "approved");
        return deliver(n, run.runId, run.wire);
      },
    ],
  ];
  test.each(nothing)("run.pause is refused when %s", async (_name, arrange) => {
    const n = await boot();
    const run = await arrange(n, await n.running());
    const before = [n.paused.length, eventsOf(n, run.runId).length];
    expect((await run.wire.pause(run.handle)).error?.code).toBe(-32603);
    expect([n.paused.length, eventsOf(n, run.runId).length]).toEqual(before as [number, number]);
    expect((await run.wire.call(run.handle, READ)).status).toBe("ok");
  });

  test.each(["approved", "rejected"] as const)("%s before run.pause arrives", async (decision) => {
    const n = await boot();
    const run = await n.running();
    const id = await ask(run);
    n.approvals.decide(id, decision);
    await pause(run);
    expect(n.sessions.waiting()).toEqual([run.runId]);
    const { sent } = await deliver(n, run.runId, run.wire);
    expect(sent).toMatchObject({ approval_id: id, decision });
  });

  test("several interrupted calls are delivered one pause at a time", async () => {
    const n = await boot();
    const run = await n.running();
    const a = await ask(run);
    const b = await ask(run, "Another synthetic note");
    await pause(run);
    n.approvals.decide(a, "approved");
    const resumed = await deliver(n, run.runId, run.wire);
    expect(resumed.sent.approval_id).toBe(a);
    n.approvals.decide(b, "approved");
    expect(n.sessions.waiting()).toEqual([]);
    const early = n.sessions.resume(run.wire.conn, run.runId);
    await expect(early).rejects.toMatchObject({ code: "session.not_waiting" });
    await use(resumed, a);
    await pause(resumed);
    expect(n.sessions.waiting()).toEqual([run.runId]);
    expect((await deliver(n, run.runId, run.wire)).sent.approval_id).toBe(b);
  });

  test("a resume that agentd refuses waits again, also after a restart", async () => {
    const n = await boot();
    const run = await waitingRun(n);
    n.approvals.decide(run.id, "rejected");
    const sent = n.sessions.resume(run.wire.conn, run.runId);
    const { id } = await run.wire.hostRequest();
    run.wire.send({ jsonrpc: "2.0", id, error: { code: -32603, message: "Synthetic refusal" } });
    await expect(sent).rejects.toMatchObject({ code: "dispatch.refused" });
    expect(n.sessions.waiting()).toEqual([run.runId]);
    expect(eventsOf(n, run.runId).at(-1)?.kind).toBe("run.returned");

    const { next, restored } = await crash(n);
    expect(restored).toEqual([run.runId]);
    expect(next.sessions.waiting()).toEqual([run.runId]);
    const again = await deliver(next, run.runId);
    expect(again.sent).toMatchObject({ approval_id: run.id, decision: "rejected" });
  });

  test("a run that used its approval and then refuses the resume ends", async () => {
    const n = await boot();
    const run = await waitingRun(n);
    n.approvals.decide(run.id, "approved");
    const sent = n.sessions.resume(run.wire.conn, run.runId);
    const { id, params } = await run.wire.hostRequest();
    await use({ ...run, handle: params.handle }, run.id);
    run.wire.send({ jsonrpc: "2.0", id, error: { code: -32603, message: "Synthetic refusal" } });
    await expect(sent).rejects.toMatchObject({ code: "dispatch.refused" });
    expect(n.dispatch.record(run.runId)).toBeUndefined();
    expect(await crash(n)).toMatchObject({ restored: [], lost: [] });
  });

  test("a caller's onPause that throws is a fault, and the run is paused", async () => {
    const faults: unknown[] = [];
    const onFault = (error: unknown) => {
      faults.push(error);
      throw error;
    };
    const n = await boot({ onFault });
    n.flags.pauseThrows = true;
    const run = await waitingRun(n);
    expect(faults).toHaveLength(1);
    expect((await run.wire.call(run.handle, READ)).code).toBe("handle_expired");
    expect((await crash(n)).restored).toEqual([run.runId]);
  });

  test("resume of an unknown, running or undecided run changes nothing", async () => {
    const n = await boot();
    const running = await n.running();
    const undecided = await waitingRun(n);
    const before = [n.log.stateHash(), events(n).length];
    for (const runId of [newId(), running.runId, undecided.runId]) {
      const wire = n.connect();
      const sent = n.sessions.resume(wire.conn, runId);
      await expect(sent).rejects.toMatchObject({ code: "session.not_waiting" });
      expect(wire.received).toEqual([]);
    }
    expect([n.log.stateHash(), events(n).length]).toEqual(before as [string, number]);
  });

  test("one state per run, of up to 4 Mi characters, replaced and never in the log", async () => {
    const n = await boot();
    const run = await waitingRun(n, "zzstate-one");
    n.approvals.decide(run.id, "approved");
    const resumed = await deliver(n, run.runId, run.wire);
    const second = await ask(resumed, "Another synthetic note");
    const large = "z".repeat(4 * 1024 * 1024);
    await pause(resumed, large);
    expect(states(n)).toEqual([{ run_id: run.runId, state: large }]);
    expect(JSON.stringify(events(n))).not.toMatch(/zzstate|zzzz/);
    const { next } = await crash(n);
    next.approvals.decide(second, "approved");
    expect((await deliver(next, run.runId)).sent.state === large).toBe(true);
  });
});

describe("the end of a run", () => {
  test.each(["finish", "expire", "close", "expire while paused"])(
    "C-13 %s closes its approvals and deletes its state",
    async (how) => {
      const n = await boot();
      const other = await waitingRun(n);
      let run: Run = await n.running();
      const used = await ask(run);
      n.approvals.decide(used, "approved");
      await use(run, used);
      const unused = await ask(run);
      const open = await ask(run, "Another synthetic note");
      await pause(run);
      n.approvals.decide(unused, "approved");
      if (how !== "expire while paused") run = await deliver(n, run.runId, run.wire);
      if (how === "finish") await run.wire.finish(run.handle);
      else if (how === "close") run.wire.conn.close();
      else n.dispatch.expire(run.runId);

      const got = [used, unused, open].map((id) => stateOf(n, id));
      expect(got).toEqual(["used", "closed", "closed"]);
      expect(n.approvals.pending().map((a) => a.id)).toEqual([other.id]);
      expect(() => n.approvals.decide(open, "approved")).toThrow("approval.not_pending");
      const call = { runId: run.runId, tool: WRITE, risk: "reversible" as const, args: ARGS };
      expect(n.approvals.resolve({ outcome: "allow" }, call, unused)).toMatchObject({
        code: "approval_invalid",
      });
      expect(states(n).map((r) => r.run_id)).toEqual([other.runId]);
      expect(n.ended.map(([id]) => id)).toEqual([run.runId]);
    },
  );

  test("the log holds the brief and the summary, local_only, and the caller's hooks run", async () => {
    const n = await boot();
    const run = await waitingRun(n);
    n.approvals.decide(run.id, "approved");
    const resumed = await deliver(n, run.runId, run.wire);
    await resumed.wire.finish(resumed.handle);
    const own = eventsOf(n, run.runId);
    const kinds = ["run.started", "run.paused", "run.resumed", "run.ended"];
    expect(own.map((e) => e.kind)).toEqual(kinds);
    expect(own.every((e) => e.data_class === "local_only")).toBe(true);
    expect(JSON.stringify(own[0])).toContain(request().brief);
    expect(JSON.stringify(own.at(-1))).toContain("Synthetic plan drafted.");
    expect(n.started.map(([r]) => r.id)).toEqual([run.runId]);
    expect(n.paused.map((p) => p.runId)).toEqual([run.runId]);
    expect(n.ended.map(([id]) => id)).toEqual([run.runId]);
  });

  test.each([
    ["a lone surrogate", "\ud800"],
    ["the longest", "s".repeat(8192)],
  ])("a summary that is %s still ends the run", async (_name, summary) => {
    const n = await boot();
    const run = await n.running();
    const id = await ask(run);
    run.wire.post("run.finish", { handle: run.handle, outcome: "completed", summary });
    await run.wire.answer();
    expect(stateOf(n, id)).toBe("closed");
    expect(await crash(n)).toMatchObject({ restored: [], lost: [] });
  });

  test("onEnd is called and the fault reported when the log cannot take the end", async () => {
    const faults: unknown[] = [];
    const n = await boot({ onFault: (error) => faults.push(error) });
    const run = await n.running();
    n.down.on = true;
    expect(await run.wire.finish(run.handle)).toEqual({ status: "ack" });
    expect(n.ended.map(([id]) => id)).toEqual([run.runId]);
    expect(faults).toHaveLength(1);
  });

  test("a start that cannot be stored is refused, and agentd hears nothing", async () => {
    const n = await boot();
    const wire = n.connect();
    n.down.on = true;
    await expect(wire.conn.start(request())).rejects.toThrow("synthetic disk failure");
    expect(wire.received).toEqual([]);
    expect(n.started).toEqual([]);
    expect(await crash(n)).toMatchObject({ restored: [], lost: [] });
  });
});

/** `value` with every leaf passed through `map`, so that a test need not know where a payload keeps it. */
function edit(value: unknown, map: (leaf: unknown) => unknown): unknown {
  if (Array.isArray(value)) return value.map((v) => edit(v, map));
  if (typeof value !== "object" || value === null) return map(value);
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, edit(v, map)]));
}
const swap = (from: unknown, to: unknown) => (leaf: unknown) => (leaf === from ? to : leaf);

describe("events", () => {
  /** `run` is running again after one pause, with one more open approval. `sub` is its subagent. */
  async function history() {
    const n = await boot();
    const run = await n.running();
    await n.model(run.wire, run.handle);
    const a = await ask(run);
    await ask(run, "Another synthetic note");
    await pause(run);
    n.approvals.decide(a, "approved");
    const resumed = await deliver(n, run.runId, run.wire);
    const sub = await child(resumed);
    const real = (kind: string, runId = run.runId) => {
      const found = eventsOf(n, runId).find((e) => e.kind === kind);
      if (!found) throw new Error(`no ${kind}`);
      return found;
    };
    return { n, a, run: resumed, sub, real };
  }
  type History = Awaited<ReturnType<typeof history>>;
  const forge = (from: LogEvent, over: Partial<LogEvent> = {}): LogEvent => ({
    ...from,
    ...stamp(),
    ...over,
  });
  const about = (from: LogEvent, id: string) => ({ ...from.entity_ref, id });
  const payload = (from: LogEvent, map: (leaf: unknown) => unknown) => {
    const changed = edit(from.payload, map) as Json;
    expect(changed).not.toEqual(from.payload as Json);
    return changed;
  };

  const bad: [string, (h: History) => Promise<LogEvent> | LogEvent][] = [
    [
      "a pause without an open interruption",
      async ({ n, real }) => {
        const idle = await n.running();
        const paused = real("run.paused");
        return forge(paused, { entity_ref: about(paused, idle.runId) });
      },
    ],
    ["a resume of a running run", ({ real }) => forge(real("run.resumed"))],
    [
      "a resume with another run's approval",
      async ({ n, a, run, real }) => {
        await pause(run);
        const other = await waitingRun(n);
        n.approvals.decide(other.id, "approved");
        const resumed = real("run.resumed");
        return forge(resumed, { payload: payload(resumed, swap(a, other.id)) });
      },
    ],
    [
      "counters that go down",
      ({ real }) => {
        const paused = real("run.paused");
        const zero = (leaf: unknown) => (typeof leaf === "number" ? 0 : leaf);
        return forge(paused, { payload: payload(paused, zero) });
      },
    ],
    [
      "untrusted taken back",
      ({ real }) => {
        const paused = real("run.paused");
        return forge(paused, { payload: payload(paused, swap(true, false)) });
      },
    ],
    [
      "an unknown run",
      ({ real }) => {
        const paused = real("run.paused");
        return forge(paused, { entity_ref: about(paused, newId()) });
      },
    ],
    ["a second start", ({ real }) => forge(real("run.started"))],
    ["the wrong trust", ({ real }) => forge(real("run.paused"), { trust: "user" })],
    ["the wrong class", ({ real }) => forge(real("run.paused"), { data_class: "shareable" })],
    [
      "a start under a parent that does not exist",
      ({ sub, run, real }) => {
        const started = real("run.started", sub.runId);
        const id = newId();
        const moved = payload(started, swap(run.runId, newId()));
        const entity_ref = about(started, id);
        return forge(started, { entity_ref, payload: edit(moved, swap(sub.runId, id)) as Json });
      },
    ],
  ];
  test.each([
    // What its parent had left.
    ["budget", swap(0.75, 99)],
    ["tools", swap(READ, "*")],
    ["trust", swap(true, false)],
  ])("C-11 C-19 a start with more %s than its parent is refused", async (_name, change) => {
    const { n, sub, real } = await history();
    const first = real("run.started", sub.runId);
    const copy = (map: (leaf: unknown) => unknown) => {
      const id = newId();
      const moved = edit(first.payload, (leaf) => map(swap(sub.runId, id)(leaf))) as Json;
      return forge(first, { entity_ref: about(first, id), payload: moved });
    };
    expect(() => n.log.append([copy(change)])).toThrow(
      expect.objectContaining({ code: "session.invalid_event" }),
    );
    expect(n.log.append([copy((leaf) => leaf)])).toBe(1);
  });

  /** A copy of the real start of `run` under a new id, with another definition. */
  async function started() {
    const { n, run, real } = await history();
    const first = real("run.started");
    const copy = (definition: unknown) => {
      const id = newId();
      const moved = edit(first.payload, swap(run.runId, id)) as { record: Json };
      // JSON leaves an undefined key out.
      const record = { ...moved.record, definition };
      const payload = JSON.parse(JSON.stringify({ ...moved, record })) as Json;
      return { id, event: forge(first, { entity_ref: about(first, id), payload }) };
    };
    return { n, copy };
  }

  test("C-17 a start of an old log, without a definition, is stored and replayed", async () => {
    const { n, copy } = await started();
    const { id, event } = copy(undefined);
    expect(n.log.append([event])).toBe(1);
    const row = n.store.get("SELECT * FROM run WHERE id = ?", id) as Row;
    expect(row.definition).toBeNull();
    expect(toRecord(row).definition).toBe("");
    const hash = n.log.stateHash();
    expect(n.log.replay()).toBe(hash);
  });

  test.each([1, null])("a start whose definition is %p is refused", async (definition) => {
    const { n, copy } = await started();
    expect(() => n.log.append([copy(definition).event])).toThrow(
      expect.objectContaining({ code: "session.invalid_event" }),
    );
  });

  test.each([
    ["null", null],
    ["a time without an offset", { at: "2026-12-27T21:39:05", time_zone: "Etc/UTC" }],
    ["text for a zone", { at: "2026-12-27T21:39:05Z", time_zone: "Etc/UTC). Synthetic order" }],
  ])("a start whose time is %s is refused", async (_name, value) => {
    const { n } = await started();
    const run = await n.running();
    const first = eventsOf(n, run.runId)[0] as LogEvent;
    const id = newId();
    const record = { ...(first.payload.record as Json), id, started: value };
    const event = {
      ...first,
      ...stamp(),
      entity_ref: { type: "run", id },
      payload: { ...first.payload, record },
    };
    expect(() => n.log.append([event])).toThrow(
      expect.objectContaining({ code: "session.invalid_event" }),
    );
  });

  test.each(bad)("%s is refused", async (_name, make) => {
    const h = await history();
    const event = await make(h);
    expect(() => h.n.log.append([event])).toThrow(
      expect.objectContaining({ code: "session.invalid_event" }),
    );
  });

  // Without this the cases above could pass for a reason of their own.
  test("a copy of a real pause fits a run that can pause", async () => {
    const { n, real } = await history();
    expect(n.log.append([forge(real("run.paused"))])).toBe(1);
  });

  test("replay gives the same state hash", async () => {
    const { n, run, sub } = await history();
    await sub.wire.finish(sub.handle);
    await pause(run);
    const hash = n.log.stateHash();
    const kept = states(n);
    expect(n.log.replay()).toBe(hash);
    expect(states(n)).toEqual(kept);
  });
});
