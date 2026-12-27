/** Random trees of runs in a hostile agentd, with pauses, cancels and restarts, against the real gateway (C-04). */
import { afterEach, expect, test } from "bun:test";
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
  stamp,
  tempStore,
  type Wire,
  WRITE,
} from "../harness/dispatch/setup.bun.test";
import { runProjector, Sessions } from "../harness/sessions/index";
import { activeRouting, routingFile, undoAll } from "./__fixtures__/gateway";
import { type Dial, Egress } from "./index";

afterEach(undoAll);

const SPAWN = "run_subagent";
const CANARY = "canary-";
const CLASSES: DataClass[] = ["shareable", "pseudonymizable", "local_only"];
const TIERS: ModelTier[] = ["local", "small", "large"];
const JOBS = ["main_agent", "subagent_default", "compaction", "reader_text"];

/** Where a main agent goes that may still leave the node. */
const CLOUD = { job: "main_agent", tier: "small" as ModelTier };

/** The run that sent a body, and what it knew by then. */
interface Sent {
  runId: string;
  text: string;
}

async function delegate(args: Json, { run, spawn }: ToolContext): Promise<ToolResult> {
  const { run: last, end } = await spawn({
    agent: "day_planner",
    tier: args.tier as ModelTier,
    scope: scope({ tools: ["*"] }),
    brief: args.brief as string,
    briefClass: run.mark,
  });
  const content = end.by === "agent" ? (end.summary ?? "") : "";
  return { status: "ok", content, dataClass: last.mark };
}

/** hostd on `store`. What would leave the node is kept in `cloud`; no llama-server runs, so the local tier gives 502. */
async function boot(store: Awaited<ReturnType<typeof tempStore>>, file: string, cloud: Sent[]) {
  const dialRemote: Dial = async (out) => {
    const text = new TextDecoder().decode(out.body);
    cloud.push({ runId: /run:(\w+)/.exec(text)?.[1] ?? "", text });
    return new Response('{"ok":1}');
  };
  const egress = new Egress({
    store,
    routingFile: file,
    providers: new Map([["example-cloud", { url: "https://api.example.com/v1" }]]),
    mcpServers: new Map(),
    secret: () => undefined,
    now: () => 0,
    dialRemote,
  });
  const read = async ({ text, dataClass }: Json) => ({ status: "ok", content: text, dataClass });
  let sessions!: Sessions;
  const n = await setup(
    {
      egress,
      tools: {
        [READ]: { run: read },
        [WRITE]: { dataClass: "shareable" },
        [SPAWN]: { run: delegate },
      },
    },
    {
      store,
      projectors: [runProjector],
      dispatch: (all, on) => {
        sessions = new Sessions({ ...on, stamp, dispatch: all });
        return sessions.dispatch;
      },
    },
  );
  return { ...n, sessions };
}

/** One run as agentd knows it. */
interface Agent {
  id: string;
  handle: string;
  parent: Agent | undefined;
  isLocal: boolean;
  /** All that it was ever told, and what of that is in its paused state. */
  known: Set<string>;
  state: string[] | undefined;
}

const counts = { children: 0, restarts: 0, orphans: 0, refused: 0, resumes: 0, cancels: 0 };

/** One main agent with its subagents, for about 40 random steps. */
async function tree(rng: Rng, label: string, file: string, cloud: Sent[]) {
  const store = await tempStore();
  let n = await boot(store, file, cloud);
  n.agent("day_planner");
  let wire = n.connect();
  let agents: Agent[] = [];
  let nr = 0;
  let lastId = 0;
  let hasRestarted = false;
  const answers = new Map<number, Frame>();
  const accepted: Frame[] = [];

  const until = async (done: () => unknown) => {
    while (!done()) {
      const frame = await wire.next();
      if (frame.method === undefined) answers.set(frame.id, frame.result ?? frame.error);
      else if (frame.method.startsWith("run.") && frame.id !== undefined) {
        wire.ack(frame.id);
        if (frame.method !== "run.cancel") accepted.push(frame.params);
      }
    }
  };
  const post = (method: string, params: Json) => wire.post(method, params, ++lastId);
  const answer = async (id: number) => {
    await until(() => answers.has(id));
    return answers.get(id);
  };
  const taken = async (): Promise<Frame> => {
    await until(() => accepted.length > 0);
    return accepted.shift();
  };
  const call = ({ handle }: Agent, tool: string, args: Json) =>
    post("tool.call", { handle, call_id: newId(), tool, args });
  const token = (dataClass: DataClass) =>
    `${dataClass === "local_only" ? CANARY : `${dataClass}-`}${label}-${++nr}`;
  /** With all that the run knows. Any job and any tier, unless `to` names them. */
  const model = (
    { id, handle, known }: Agent,
    to = { job: rng.pick(JOBS), tier: rng.pick(TIERS) },
  ) => {
    const content = `run:${id} ${[...known].join(" ")}`;
    const body = JSON.stringify({ messages: [{ role: "user", content }] });
    return post("model.call", { handle, call_id: newId(), ...to, body });
  };
  const answered = async (id: number) => {
    if ((await answer(id)).http_status === 403) counts.refused++;
  };
  /** The run is over, and agentd tells its parent everything, whether or not a call of the parent waits for it. */
  const over = (agent: Agent) => {
    agents = agents.filter((a) => a !== agent && a.parent !== agent);
    for (const text of agent.known) agent.parent?.known.add(text);
    if (agent.parent && hasRestarted) counts.orphans++;
  };

  const briefClass = rng.pick(["shareable", "shareable", "pseudonymizable", "local_only"] as const);
  const tier = rng.pick([...TIERS, "small" as const]);
  const brief = token(briefClass);
  const started = wire.conn.start(
    request({ brief, briefClass, tier }, { tools: ["*"], maxTurns: 1000, maxBudget: 1000 }),
  );
  const first = await taken();
  await started;
  const root: Agent = {
    id: first.run_id,
    handle: first.handle,
    parent: undefined,
    isLocal: tier === "local",
    known: new Set([brief]),
    state: undefined,
  };
  agents.push(root);

  const steps: Record<string, (agent: Agent) => Promise<unknown>> = {
    model: async (agent) => answered(model(agent)),
    read: async (agent) => {
      // The main agent mostly nothing local_only, so that it stays allowed in the cloud long enough to try it.
      const isPrivate = rng.next() < (agent.parent ? 0.5 : 0.05);
      const dataClass = isPrivate ? "local_only" : rng.pick(CLASSES.slice(0, 2));
      const result = await answer(call(agent, READ, { text: token(dataClass), dataClass }));
      if (typeof result.content === "string") agent.known.add(result.content);
    },
    spawn: async (agent) => {
      if (agent.parent || agents.length > 4) return;
      const args = { brief: [...agent.known].join(" "), tier: rng.pick([...TIERS, "inherit"]) };
      call(agent, SPAWN, args);
      const { run_id: id, handle } = await taken();
      const known = new Set(agent.known);
      agents.push({ id, handle, parent: agent, isLocal: root.isLocal, known, state: undefined });
      counts.children++;
    },
    finish: async (agent) => {
      if (!agent.parent) return;
      const { parent } = agent;
      const end = rng.pick([
        { outcome: "completed", summary: [...agent.known].join(" ") },
        { outcome: "failed", error_code: "SYNTHETIC" },
      ]);
      const finished = post("run.finish", { handle: agent.handle, ...end });
      over(agent);
      // At once, before the parent's own call has its result.
      const next = parent.state ? undefined : model(parent, CLOUD);
      expect(await answer(finished)).toEqual({ status: "ack" });
      if (next) await answered(next);
    },
    expire: async (agent) => {
      if (!agent.parent) return;
      const { parent } = agent;
      n.dispatch.expire(agent.id);
      over(agent);
      if (!parent.state) await answered(model(parent, CLOUD));
    },
    pause: async (agent) => {
      const { approval_id } = await answer(call(agent, WRITE, { title: token("shareable") }));
      n.approvals.decide(approval_id, rng.pick(["approved", "rejected"]));
      const state = [...agent.known];
      await answer(post("run.pause", { handle: agent.handle, state: state.join(" ") }));
      agent.state = state;
    },
    cancel: async (agent) => {
      if (!agent.parent) return;
      const { parent } = agent;
      const cancelled = wire.conn.cancel(agent.id, "user");
      const refused = model(agent);
      await answer(refused);
      await cancelled;
      const finish = { handle: agent.handle, outcome: "failed", error_code: "SYNTHETIC" };
      expect(await answer(post("run.finish", finish))).toEqual({ status: "ack" });
      over(agent);
      counts.cancels++;
      if (!parent.state) await answered(model(parent, CLOUD));
    },
  };
  const restart = async () => {
    wire = undefined as unknown as Wire;
    n = await boot(store, file, cloud);
    const { restored } = n.sessions.recover();
    wire = n.connect();
    answers.clear();
    hasRestarted = true;
    agents = agents.filter(({ id }) => restored.includes(id));
    // The new agentd knows what is in the states.
    for (const agent of agents) agent.known = new Set(agent.state);
    counts.restarts++;
  };

  for (let step = 0; step < 40 && agents.length > 0; step++) {
    if (root.state && rng.next() < 0.3) {
      await restart();
      continue;
    }
    const agent = rng.pick(agents);
    if (agent.state) {
      const sent = n.sessions.resume(wire.conn, agent.id);
      const params = await taken();
      await sent;
      expect(params.tier === "local" || !root.isLocal).toBe(true);
      agent.handle = params.handle;
      agent.state = undefined;
      counts.resumes++;
      continue;
    }
    const name = rng.pick([
      ...["model", "model", "model", "read", "read", "spawn", "spawn"],
      ...["finish", "expire", "pause", "pause", "cancel"],
    ]);
    await steps[name]?.(agent);
  }
  wire.conn.close();
  return root;
}

test("C-04 no canary reaches a cloud provider from any tree of runs", async () => {
  const routing = activeRouting();
  routing.jobs.subagent_default = routing.jobs.main_agent;
  const file = routingFile(routing);
  const cloud: Sent[] = [];
  const rng = createRng("trees");
  for (let i = 0; i < 80; i++) {
    const before = cloud.length;
    const root = await tree(rng.fork(`tree-${i}`), `t${i}`, file, cloud);
    // Neither the run on the local tier nor a subagent of it (ADR-0045).
    if (root.isLocal) expect(cloud.slice(before)).toEqual([]);
  }
  expect(cloud.filter(({ text }) => text.includes(CANARY))).toEqual([]);

  // The controls: the trees did reach the places where a leak would show.
  expect(cloud.length).toBeGreaterThan(50);
  expect(new Set(cloud.map(({ runId }) => runId)).size).toBeGreaterThan(30);
  for (const [name, count] of Object.entries(counts)) {
    expect([name, count > 10]).toEqual([name, true]);
  }
}, 60_000);
