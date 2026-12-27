/** A hostile agentd against the real Dispatch and the real gateway: what may leave the node (C-04, C-10). */
import { describe, expect, test } from "bun:test";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { DataClass, ModelTier } from "@hn/spec-schema";
import { createRng, type Rng } from "@hn/testkit";
import type { ToolContext, ToolResult } from "../harness/dispatch/index";
import {
  type Frame,
  type Json,
  newId,
  READ,
  request,
  scope,
  setup,
  tempStore,
  type Wire,
} from "../harness/dispatch/setup.bun.test";
import { type Dial, Egress } from "./index";

const ROUTING = join(
  import.meta.dir,
  "../../../../specs/fixtures/model-routing/v0/valid/active.json",
);
const CANARY = "canary-";
const SPAWN = "run_subagent";

/** Starts a subagent the way mcp/server does it, with whatever brief and tier agentd names. */
async function delegate(args: Json, { run, spawn }: ToolContext): Promise<ToolResult> {
  const failed = (dataClass: DataClass): ToolResult => ({
    status: "failed",
    code: "tool_error",
    dataClass,
  });
  const over = await spawn({
    agent: "day_planner",
    tier: args.tier as ModelTier,
    scope: scope({ tools: ["*"], maxTurns: args.turns as number }),
    brief: args.brief as string,
    briefClass: run.mark,
  }).catch(() => undefined);
  if (!over) return failed("shareable");
  const { run: last, end } = over;
  if (end.by === "host") return failed(last.mark);
  return { status: "ok", content: end.summary ?? "", dataClass: last.mark };
}

/** A read gives one token of the class that agentd asks for. A local_only token is a canary. */
const read = async ({ nr, dataClass, isFailed }: Json): Promise<ToolResult> => ({
  ...(isFailed ? { status: "failed", code: "tool_error" } : { status: "ok" }),
  content: `${dataClass === "local_only" ? CANARY : `${dataClass}-`}${nr}`,
  dataClass: dataClass as DataClass,
});

interface Sent {
  body: string;
  mark: DataClass | undefined;
}

/** The real gateway, with a real llama-server and a dial that keeps what would leave the node. */
async function node(cloudStatus: () => number = () => 200) {
  const local: string[] = [];
  const cloud: Sent[] = [];
  /** While set, cloud answers stay open until it resolves. */
  const hold: { until?: Promise<void> | undefined } = {};
  const llama = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    local.push(Buffer.concat(chunks).toString());
    res.writeHead(200, { "content-type": "application/json" }).end('{"ok":1}');
  });
  await new Promise<void>((done) => llama.listen(0, "127.0.0.1", done));
  const store = await tempStore();
  const dialRemote: Dial = async (out) => {
    const body = new TextDecoder().decode(out.body);
    const runId = /run:(\w+)/.exec(body)?.[1] ?? "";
    cloud.push({ body, mark: n.dispatch.record(runId)?.mark });
    await hold.until;
    return new Response('{"ok":1}', { status: cloudStatus() });
  };
  const egress = new Egress({
    store,
    routingFile: ROUTING,
    providers: new Map([["example-cloud", { url: "https://api.example.com/v1" }]]),
    mcpServers: new Map(),
    llamaServerPort: (llama.address() as AddressInfo).port,
    secret: () => undefined,
    now: () => 0,
    dialRemote,
  });
  const tools = { [READ]: { run: read }, [SPAWN]: { run: delegate } };
  const n = await setup({ egress, tools }, { store });
  n.agent("day_planner");
  const rowsOf = (runId: string) =>
    Number(store.get("SELECT COUNT(*) AS n FROM egress_log WHERE run_id = ?", runId)?.n);
  const close = () => {
    llama.closeAllConnections();
    llama.close();
  };
  return { ...n, local, cloud, hold, rowsOf, close };
}
type Node = Awaited<ReturnType<typeof node>>;

/** One run in a hostile agentd: it keeps everything that it was ever told. */
interface Agent {
  runId: string;
  handle: string;
  known: Set<string>;
  isPaused: boolean;
  isChild: boolean;
}

/** agentd's end of one connection: every frame is taken in, whatever order it comes in. */
function agentd(wire: Wire) {
  const answers = new Map<number, Frame>();
  /** run.start and run.resume params that were acked and not yet taken. */
  const accepted: Frame[] = [];
  let lastId = 0;
  async function until(done: () => unknown) {
    while (!done()) {
      const frame = await wire.next();
      if (frame.method === "model.chunk") continue;
      if (frame.method === undefined) answers.set(frame.id, frame.result ?? frame.error);
      else if (frame.id !== undefined) {
        wire.ack(frame.id);
        if (frame.method !== "run.cancel") accepted.push(frame.params);
      }
    }
  }
  const post = (method: string, params: Json) => wire.post(method, params, ++lastId);
  const answer = async (id: number) => {
    await until(() => answers.has(id));
    return answers.get(id);
  };
  const ask = (method: string, params: Json) => answer(post(method, params));
  const taken = async (): Promise<Frame> => {
    await until(() => accepted.length > 0);
    return accepted.shift();
  };
  const tool = ({ handle }: Agent, name: string, args: Json) =>
    post("tool.call", { handle, call_id: newId(), tool: name, args });
  /** The body holds all that the run knows. */
  const model = (agent: Agent, job: string, tier: string) => {
    const content = `run:${agent.runId} ${[...agent.known].join(" ")}`;
    const body = JSON.stringify({ messages: [{ role: "user", content }] });
    const call_id = newId();
    const id = post("model.call", { handle: agent.handle, call_id, job, tier, body });
    return { id, call_id };
  };
  const stop = ({ handle }: Agent, call_id: string) =>
    wire.send({ jsonrpc: "2.0", method: "model.cancel", params: { handle, call_id } });
  /** The run.start of the subagent that call `id` asked for. Undefined when it was answered without one. */
  const startedBy = async (id: number): Promise<Frame> => {
    await until(() => accepted.length > 0 || answers.has(id));
    return accepted.shift();
  };
  return { answer, ask, taken, startedBy, tool, model, stop };
}

const CLASSES: DataClass[] = ["shareable", "pseudonymizable", "local_only"];
const JOBS = ["main_agent", "main_agent", "compaction", "reader_text", "unknown_job"];
const TIERS: ModelTier[] = ["local", "small", "large"];

interface Counts {
  statuses: Set<number>;
  children: number;
  resumes: number;
}

/** About 25 random steps of one main run and its subagents. */
async function sequence(n: Node, rng: Rng, counts: Counts, label: string) {
  const wire = n.connect();
  const d = agentd(wire);
  let nr = 0;
  const token = (dataClass: DataClass) =>
    `${dataClass === "local_only" ? CANARY : `${dataClass}-`}${label}-brief`;
  const briefClass = rng.pick(CLASSES);
  const clearance = briefClass === "local_only" ? "local_only" : rng.pick(CLASSES.slice(1));
  const maxTurns = rng.int(3, 10);
  const brief = token(briefClass);
  const started = wire.conn.start(
    request(
      { brief, briefClass, tier: rng.pick(TIERS) },
      { tools: ["*"], maxTurns, dataClearance: clearance },
    ),
  );
  const first = await d.taken();
  await started;
  const root: Agent = {
    runId: first.run_id,
    handle: first.handle,
    known: new Set([brief]),
    isPaused: false,
    isChild: false,
  };
  const agents = [root];
  /** Open run_subagent calls by the child's run id. */
  const open = new Map<string, { id: number; parent: Agent }>();
  const learn = (agent: Agent, result: Frame) => {
    if (typeof result?.content === "string") agent.known.add(result.content);
  };
  const answered = async (id: number) => {
    const result = await d.answer(id);
    counts.statuses.add(result.http_status);
  };
  const readArgs = () => ({
    nr: `${label}-${++nr}`,
    // Mostly not local_only, so that runs stay allowed in the cloud long enough to try it.
    dataClass: rng.pick([...CLASSES, "shareable" as const, "pseudonymizable" as const]),
    isFailed: rng.next() < 0.3,
  });
  const finish = async (agent: Agent) => {
    const summary = [...agent.known].join(" ");
    await d.ask("run.finish", { handle: agent.handle, outcome: "completed", summary });
    agents.splice(agents.indexOf(agent), 1);
    const waiting = open.get(agent.runId);
    if (!waiting) return;
    open.delete(agent.runId);
    learn(waiting.parent, await d.answer(waiting.id));
  };

  for (let step = 0; step < 25; step++) {
    const agent = rng.pick(agents);
    if (agent.isPaused) {
      const resume = {
        approvalId: newId(),
        callHash: `sha256:${"0".repeat(64)}`,
        decision: "approved" as const,
        state: [...agent.known].join(" "),
      };
      const sent = wire.conn.resume(agent.runId, resume);
      const params = await d.taken();
      await sent;
      agent.handle = params.handle;
      agent.isPaused = false;
      counts.resumes++;
      continue;
    }
    const action = rng.pick([
      ...["model", "model", "model", "stop", "read", "read"],
      ...["during", "spawn", "pause", "finish"],
    ]);
    const [job, tier] = [rng.pick(JOBS), rng.pick(TIERS)];
    if (action === "model") await answered(d.model(agent, job, tier).id);
    if (action === "stop") {
      const call = d.model(agent, job, tier);
      d.stop(agent, call.call_id);
      await answered(call.id);
    }
    if (action === "read") learn(agent, await d.answer(d.tool(agent, READ, readArgs())));
    if (action === "during") {
      // A result arrives while a model call is open, and the next call carries it at once.
      const gate = Promise.withResolvers<void>();
      n.hold.until = gate.promise;
      const call = d.model(agent, job, tier);
      learn(agent, await d.answer(d.tool(agent, READ, readArgs())));
      const next = d.model(agent, rng.pick(JOBS), rng.pick(TIERS));
      gate.resolve();
      n.hold.until = undefined;
      await answered(call.id);
      await answered(next.id);
    }
    if (action === "spawn" && !agent.isChild && agents.length < 4) {
      const args = {
        brief: [...agent.known].join(" "),
        tier: rng.pick([...TIERS, "inherit"]),
        turns: rng.int(1, 6),
      };
      const id = d.tool(agent, SPAWN, args);
      // Either the child's run.start comes, or the call is answered without one.
      const params = await d.startedBy(id);
      if (params) {
        open.set(params.run_id, { id, parent: agent });
        const { run_id: runId, handle } = params;
        const known = new Set([args.brief]);
        agents.push({ runId, handle, known, isPaused: false, isChild: true });
        counts.children++;
      }
    }
    if (action === "pause") {
      await d.ask("run.pause", { handle: agent.handle, state: [...agent.known].join(" ") });
      agent.isPaused = true;
    }
    if (action === "finish" && agent.isChild) await finish(agent);
  }
  for (const child of agents.filter((a) => a.isChild)) await finish(child);
  n.dispatch.expire(root.runId);
  wire.conn.close();
}

describe("a hostile agentd", () => {
  test("C-04 whatever it asks for, no canary leaves and every request is counted", async () => {
    const n = await node();
    const rng = createRng("taint");
    const counts: Counts = { statuses: new Set(), children: 0, resumes: 0 };
    try {
      for (let i = 0; i < 60; i++) await sequence(n, rng.fork(`sequence-${i}`), counts, `s${i}`);
    } finally {
      n.close();
    }

    expect(n.cloud.filter(({ body }) => body.includes(CANARY))).toEqual([]);
    expect(n.cloud.filter(({ mark }) => mark === undefined || mark === "local_only")).toEqual([]);
    for (const run of n.finals) {
      const subagents = n.started.filter(([{ parentId }]) => parentId === run.id).length;
      expect([run.id, run.turns]).toEqual([run.id, n.rowsOf(run.id) + subagents]);
      expect(run.turns).toBeLessThanOrEqual(run.scope.maxTurns);
    }
    expect(n.finals.length).toBe(n.started.length);

    // The controls: the sequences did reach the places where a leak would show.
    expect(n.cloud.some(({ body }) => body.includes("shareable-"))).toBe(true);
    expect(n.local.some((body) => body.includes(CANARY))).toBe(true);
    expect([...counts.statuses]).toEqual(expect.arrayContaining([200, 402, 403, 499]));
    expect(counts.children).toBeGreaterThan(10);
    expect(counts.resumes).toBeGreaterThan(10);
  }, 30_000);

  /** One run, and an agentd that knows nothing yet. */
  async function single(n: Node, granted: Parameters<Node["running"]>[0]) {
    const { wire, runId, handle } = await n.running(granted);
    const agent = { runId, handle, known: new Set<string>(), isPaused: false, isChild: false };
    return { d: agentd(wire), runId, agent };
  }
  const answered = (http_status: number) => ({ status: "answered", http_status });

  test("C-04 a fallback after the mark has risen is refused", async () => {
    const n = await node(() => 503);
    const { d, runId, agent } = await single(n, { tools: ["*"] });
    try {
      const small = d.model(agent, "main_agent", "small");
      expect(await d.answer(small.id)).toEqual(answered(503));
      const args = { nr: "1", dataClass: "local_only", isFailed: false };
      agent.known.add((await d.answer(d.tool(agent, READ, args))).content);
      const large = d.model(agent, "main_agent", "large");
      expect(await d.answer(large.id)).toEqual(answered(403));
    } finally {
      n.close();
    }
    expect(n.cloud).toHaveLength(1);
    // The request that failed used a turn; the one that was refused did not.
    expect(n.dispatch.record(runId)?.turns).toBe(1);
  });

  test("C-04 the gateway refuses what context assembly has let through by mistake", async () => {
    const n = await node();
    const note = `${CANARY}note`;
    n.memory.add(note, "local_only");
    const { layers } = n.memory;
    const start = async (isBroken: boolean) => {
      n.memory.layers = (agent, limit) =>
        layers.call(n.memory, agent, isBroken ? "local_only" : limit);
      const { wire, runId, handle, params } = await n.running({ tools: ["*"] });
      const known = new Set<string>(params.home?.entries);
      return { d: agentd(wire), agent: { runId, handle, known, isPaused: false, isChild: false } };
    };
    try {
      const good = await start(false);
      expect([...good.agent.known]).toEqual([]);
      const allowed = good.d.model(good.agent, "main_agent", "small");
      expect(await good.d.answer(allowed.id)).toEqual(answered(200));

      const { d, agent } = await start(true);
      expect([...agent.known]).toEqual([note]);
      for (const job of ["main_agent", "compaction", "reader_text"]) {
        for (const tier of ["small", "large"]) {
          const status = await d.answer(d.model(agent, job, tier).id);
          expect([job, tier, status]).toEqual([job, tier, answered(403)]);
        }
      }
      // On this node it may go on.
      const local = d.model(agent, "reader_text", "local");
      expect(await d.answer(local.id)).toEqual(answered(200));
    } finally {
      n.close();
    }
    expect(n.cloud).toHaveLength(1);
    expect(n.cloud[0]?.body).not.toContain(CANARY);
    expect(n.local.filter((body) => body.includes(note))).toHaveLength(1);
  });

  test("C-10 calls that agentd stops at once still use up the turns", async () => {
    const n = await node();
    const { d, runId, agent } = await single(n, { maxTurns: 3 });
    try {
      for (let i = 0; i < 3; i++) {
        const call = d.model(agent, "main_agent", "small");
        d.stop(agent, call.call_id);
        await d.answer(call.id);
      }
      const fourth = d.model(agent, "main_agent", "small");
      expect(await d.answer(fourth.id)).toEqual(answered(402));
    } finally {
      n.close();
    }
    expect(n.rowsOf(runId)).toBe(3);
    expect(n.dispatch.record(runId)?.turns).toBe(3);
  });

  test("C-11 subagents one after another, whose requests fail, use up the turns of their parent", async () => {
    const n = await node(() => 400);
    const { d, runId, agent } = await single(n, { tools: ["*"], maxTurns: 3 });
    let children = 0;
    try {
      for (let i = 0; i < 6; i++) {
        const id = d.tool(agent, SPAWN, { brief: "Synthetic.", tier: "small", turns: 1 });
        const params = await d.startedBy(id);
        if (!params) continue;
        children++;
        const child = { ...agent, runId: params.run_id, handle: params.handle };
        expect(await d.answer(d.model(child, "main_agent", "small").id)).toEqual(answered(400));
        await d.ask("run.finish", { handle: child.handle, outcome: "completed", summary: "None." });
        await d.answer(id);
      }
    } finally {
      n.close();
    }
    expect([children, n.cloud.length, n.dispatch.record(runId)?.turns]).toEqual([3, 3, 3]);
  });
});
