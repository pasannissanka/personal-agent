// Runs whose children cannot be kept apart, as on Windows (ADR-0052). Without `beside`, as on Linux, they can.
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { Egress } from "../../egress/index";
import { Beside, childrenUp } from "../../launcher/index";
import { IS_WINDOWS } from "../../launcher/windows";
import { Solver } from "../solver/index";
import { Dispatch } from "./index";
import {
  type Host,
  newId,
  READ,
  request,
  type SetupOptions,
  setup,
  stamp,
  tempStore,
  type Wire,
  WRITE,
} from "./setup.bun.test";

const ROUTING = join(
  import.meta.dir,
  "../../../../../specs/fixtures/model-routing/v0/valid/active.json",
);
const BODY = JSON.stringify({
  model: "small",
  messages: [{ role: "user", content: "Synthetic question." }],
});
const CLEAN = { mark: "shareable", untrusted: false };
const SEEN = { mark: "local_only", untrusted: true };
const typed = { briefTrusted: true } as const;

/** A gateway to a cloud model that always answers. */
async function cloud(onDial = () => {}) {
  const store = await tempStore();
  const egress = new Egress({
    store,
    routingFile: ROUTING,
    providers: new Map([["example-cloud", { url: "https://api.example.com/v1" }]]),
    mcpServers: new Map(),
    secret: () => undefined,
    now: () => 0,
    dialRemote: async () => {
      onDial();
      return new Response("synthetic");
    },
  });
  return { store, egress };
}
/** A node where WRITE returns untrusted local_only data. */
async function node(options: SetupOptions = {}, host: Host = {}) {
  const beside = new Beside();
  const n = await setup({ beside, tools: { [WRITE]: { risk: "read" } }, ...options }, host);
  return { n, beside };
}
const askModel = (wire: Wire, handle: string) => {
  wire.post("model.call", {
    handle,
    call_id: newId(),
    job: "main_agent",
    tier: "small",
    body: BODY,
  });
  return wire.answer();
};

describe("runs that are up together", () => {
  test.each([
    ["beside each other", true, 403, 1],
    ["kept apart", false, 200, 2],
  ])("C-04 one of two runs %s reads local_only data", async (_, isShared, status, dialled) => {
    let dials = 0;
    const { store, egress } = await cloud(() => dials++);
    const { n } = await node({ egress, ...(!isShared && { beside: undefined }) }, { store });
    n.agent("day_planner");
    const [a, b] = [await n.running(), await n.running()];
    expect(await askModel(b.wire, b.handle)).toMatchObject({ http_status: 200 });
    await a.wire.call(a.handle, WRITE);
    expect(await askModel(b.wire, b.handle)).toMatchObject({ http_status: status });
    expect(dials).toBe(dialled);
  });

  test.each([
    ["beside it", 403, true],
    ["kept apart", 200, false],
  ])(
    "C-04 while engined works on local_only records, a cloud call of another run %s gets %d",
    async (_, status, isShared) => {
      const { store, egress } = await cloud();
      const beside = isShared ? new Beside() : undefined;
      const engined = Promise.withResolvers<string>();
      const started = Promise.withResolvers<void>();
      const solver = new Solver({
        store,
        beside,
        run: () => {
          started.resolve();
          return engined.promise;
        },
      });
      const id = newId();
      const args = {
        engine: "schedule",
        start: "2026-03-02T09:00:00Z",
        end: "2026-03-02T17:00:00Z",
      } as const;
      const run = async () => {
        const { dataClass } = await solver.solve(
          { ...args, tasks: [{ id }] },
          { limit: "local_only" },
        );
        return { status: "ok", trusted: true, content: 1, dataClass };
      };
      const n = await setup(
        { egress, beside, tools: { [WRITE]: { risk: "read", run } } },
        { store },
      );
      n.log.append([
        {
          ...stamp(),
          source: "test",
          kind: "task.created",
          entity_ref: { type: "task", id },
          payload: { kind: "task", title: "Synthetic task", status: "todo", effort_minutes: 30 },
          provenance: { source: "testkit" },
          trust: "user",
          data_class: "local_only",
        },
      ]);
      n.agent("day_planner");
      const [a, b] = [await n.running({}, typed), await n.running({}, typed)];
      expect(await askModel(b.wire, b.handle)).toMatchObject({ http_status: 200 });
      const call = a.wire.call(a.handle, WRITE);
      await started.promise;
      expect(await askModel(b.wire, b.handle)).toMatchObject({ http_status: status });
      engined.resolve("");
      await call;
    },
  );

  test("C-04 C-19 the others have the marks before the data goes to the child", async () => {
    const { n } = await node();
    const a = await n.running({}, typed);
    const b = await n.running({}, typed);
    const sub = await b.wire.start(request({ parentId: b.runId }));
    let seen: unknown;
    a.wire.socket.on("data", () => {
      seen ??= [b.runId, sub.runId].map((id) => n.dispatch.record(id));
    });
    expect(n.dispatch.record(a.runId)?.mark).toBe("shareable");
    expect(await a.wire.call(a.handle, WRITE)).toMatchObject({ status: "ok" });
    expect(seen).toMatchObject([SEEN, SEEN]);
  });

  test.each([
    ["stored with the marks", false],
    ["over when they cannot be stored", true],
  ])("C-04 C-19 a paused run whose child is up is %s", async (_, isBroken) => {
    const counted: unknown[] = [];
    const onCount = (id: string) => {
      if (isBroken) throw new Error("synthetic disk failure");
      counted.push([id, n.dispatch.record(id)?.mark]);
    };
    const { n } = await node({ onCount });
    const [a, b, c] = [await n.running(), await n.running(), await n.running()];
    await b.wire.pause(b.handle);
    await a.wire.call(a.handle, WRITE);
    expect(counted).toEqual(isBroken ? [] : [[b.runId, "local_only"]]);
    expect(n.dispatch.record(b.runId)?.mark).toBe(isBroken ? undefined : "local_only");
    expect(n.dispatch.record(c.runId)?.mark).toBe("local_only");
  });

  test("C-04 C-19 a run that starts or resumes takes part from then on", async () => {
    const { n, beside } = await node();
    // Its child is gone, so nobody can give it anything.
    const away = await n.running({}, typed);
    await away.wire.pause(away.handle);
    away.wire.conn.close();
    const a = await n.running({}, typed);
    expect(n.dispatch.record(a.runId)).toMatchObject(CLEAN);
    await a.wire.call(a.handle, WRITE);
    expect(n.dispatch.record(away.runId)).toMatchObject(CLEAN);

    const late = await n.running({}, typed);
    expect(n.started.at(-1)?.[0]).toMatchObject({ id: late.runId, ...SEEN });
    await n.connect().resume(away.runId);
    expect(n.dispatch.record(away.runId)).toMatchObject(SEEN);
    expect(beside.marks).toMatchObject(SEEN);
  });

  test("C-04 C-19 a marked run that starts or resumes marks the others", async () => {
    const { n } = await node();
    const a = await n.running({}, typed);
    await n.running({}, { briefClass: "pseudonymizable" });
    expect(n.dispatch.record(a.runId)).toMatchObject({ mark: "pseudonymizable", untrusted: true });

    const { n: other } = await node();
    const marked = await other.running({}, { briefClass: "local_only" });
    await marked.wire.pause(marked.handle);
    marked.wire.conn.close();
    const b = await other.running({}, typed);
    expect(other.dispatch.record(b.runId)).toMatchObject(CLEAN);
    await other.connect().resume(marked.runId);
    expect(other.dispatch.record(b.runId)).toMatchObject(SEEN);
  });

  test("C-04 C-19 a child without a run counts too, and passes on what it was given", async () => {
    const { n, beside } = await node();
    const a = await n.running({}, typed);
    const leave = beside.enter({ mark: "pseudonymizable", untrusted: true });
    expect(n.dispatch.record(a.runId)).toMatchObject({ mark: "pseudonymizable", untrusted: true });
    await a.wire.call(a.handle, WRITE);
    a.wire.conn.close();
    const b = await n.running({}, typed);
    expect(n.dispatch.record(b.runId)).toMatchObject(SEEN);
    b.wire.conn.close();
    leave();
    // Nobody is left who could have it.
    const c = await n.running({}, typed);
    expect(n.dispatch.record(c.runId)).toMatchObject(CLEAN);
  });

  test("C-04 C-19 without a word about it, dispatch shares the marks of the launcher's children on Windows", async () => {
    const dispatch: Host["dispatch"] = ({ beside: _, ...rest }) => new Dispatch(rest);
    const n = await setup({}, { dispatch });
    const a = await n.running({}, typed);
    const leave = childrenUp?.enter({ mark: "local_only", untrusted: true });
    expect(n.dispatch.record(a.runId)).toMatchObject(IS_WINDOWS ? SEEN : CLEAN);
    leave?.();
    a.wire.conn.close();
  });

  test("C-19 the end of a subagent marks the runs beside its parent", async () => {
    const { n } = await node({
      tools: {
        [READ]: {
          run: async () => ({ status: "ok", trusted: true, content: 1, dataClass: "shareable" }),
        },
      },
    });
    const a = await n.running({}, typed);
    const b = await n.running({}, typed);
    const sub = await a.wire.start(request({ parentId: a.runId, ...typed }));
    expect(n.dispatch.record(b.runId)).toMatchObject(CLEAN);
    await a.wire.finish(sub.handle);
    expect(n.dispatch.record(b.runId)).toMatchObject({ mark: "shareable", untrusted: true });
  });
});
