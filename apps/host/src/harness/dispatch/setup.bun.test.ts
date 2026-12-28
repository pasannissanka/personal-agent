/** Shared by the dispatch tests; holds no tests. A real store, Approvals and Registry behind a real duplex pair. */
import { afterEach } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Duplex } from "node:stream";
import { redact } from "@hn/log";
import type { RegistryAuthor, RegistryKind } from "@hn/spec-schema";
import { createRng, FakeClock, readFixtureJson, ulid } from "@hn/testkit";
import type { CallingRun, ChildRuns } from "../../egress/index";
import type { PlatformPort } from "../../platform";
import { contentHash, Registry, registryProjector } from "../../registry/index";
import { EventLog, entityProjector, openStore, type Projector, type Store } from "../../store";
import { Approvals, approvalProjector } from "../approvals/index";
import { Memory, memoryProjector } from "../memory/index";
import type { RunScope } from "../permissions/index";
import { Questions, questionProjector } from "../questions/index";
import {
  Dispatch,
  type DispatchOptions,
  type HostTool,
  type RunRecord,
  type RunRequest,
} from "./index";

export type Json = Record<string, unknown>;
// biome-ignore lint/suspicious/noExplicitAny: frames are read off the wire and asserted on.
export type Frame = any;

export const READ = "query";
export const WRITE = "mcp__notes__create_page";
export const ARGS = { title: "Synthetic note" };
/** The run that the v2 fixtures and every cassette describe: its agent, tools and routing. */
export const RUN = readFixtureJson<{ params: Frame }>(
  "ipc-host-request/v2/valid/run-start.json",
).params;
/** What a tool of that name says about itself. */
export const describeTool = (name: string) => {
  const known = (RUN.tools as Frame[]).find((t) => t.name === name);
  return {
    description: (known?.description ?? `Synthetic tool ${name}.`) as string,
    inputSchema: (known?.input_schema ?? { type: "object", properties: {} }) as Json,
  };
};

const dirs: string[] = [];
const stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const clock = new FakeClock();
const rng = createRng("dispatch");
export const newId = () => ulid(rng, clock);
export const stamp = () => {
  clock.advance(1000);
  return { id: newId(), clock: { physical: clock.now(), logical: 0, node: "node-test" } };
};
const platform: PlatformPort = { databaseKey: async () => redact(new Uint8Array(32).fill(7)) };

export const scope = (over: Partial<RunScope> = {}): RunScope => ({
  tools: [READ, WRITE],
  disallowedTools: [],
  dataClearance: "local_only",
  riskCeiling: "money",
  maxTurns: 10,
  maxBudget: 1,
  spawnDepth: 1,
  ...over,
});
export const request = (
  over: Partial<RunRequest> = {},
  granted: Partial<RunScope> = {},
): RunRequest => ({
  agent: "day_planner",
  tier: "small",
  scope: scope(granted),
  brief: "Plan a synthetic test day for the example persona.",
  briefClass: "shareable",
  ...over,
});

export async function tempStore() {
  const dir = mkdtempSync(join(tmpdir(), "hn-dispatch-"));
  dirs.push(dir);
  const store = await openStore({ path: join(dir, "node.db"), platform });
  // Nothing here survives the process, so nothing has to reach the disk. Thousands of flushes let tests run out of
  // time on a runner with a slow disk.
  store.run("PRAGMA synchronous = OFF");
  stores.push(store);
  return store;
}

export type SetupOptions = Omit<Partial<DispatchOptions>, "tools" | "egress"> & {
  tools?: Record<string, Json>;
  /** A part that is left out is the default. `{ routing: undefined }` is a node without a routing. */
  egress?: Partial<DispatchOptions["egress"]>;
};
/** For a module that keeps state: its projectors, who owns the Dispatch, and the store of an earlier hostd. */
export interface Host {
  store?: Store;
  projectors?: Projector[];
  dispatch?: (options: DispatchOptions, on: { store: Store; log: EventLog }) => Dispatch;
}

export async function setup(options: SetupOptions = {}, host: Host = {}) {
  const store = host.store ?? (await tempStore());
  const own = host.projectors ?? [];
  const waits = [approvalProjector, questionProjector];
  const base = [entityProjector, ...waits, registryProjector, memoryProjector];
  const log = new EventLog(store, [...base, ...own.filter((p) => !base.includes(p))]);
  const approvals = new Approvals({ store, log, stamp });
  const questions = new Questions({ store, log, stamp });
  const memory = new Memory({ store, log, stamp });
  const checks = { permission: () => [], hook: () => [], agent: () => [], pack: () => [] };
  const registry = new Registry({ store, log, stamp, checks });
  const ran: { tool: string; args: Json }[] = [];
  const paused: { runId: string; state: string }[] = [];
  const ended: [string, unknown][] = [];
  const started: [RunRecord, string][] = [];
  const finals: RunRecord[] = [];
  const flags: { registryThrows?: RegistryKind; pauseThrows?: boolean } = {};
  const children: ChildRuns[] = [];
  const tool = (name: string, over: Json): [string, HostTool] => {
    const dataClass = name === WRITE ? "local_only" : "shareable";
    const run = async () => ({ status: "ok", content: { created: true }, dataClass });
    const risk = name === WRITE ? "reversible" : "read";
    const base = { ...describeTool(name), risk, dataClass, run, ...over };
    const spied = async (args: Json, context: unknown) => {
      ran.push({ tool: name, args });
      return (base.run as (a: Json, c: unknown) => Promise<unknown>)(args, context);
    };
    return [name, { ...base, run: spied } as unknown as HostTool];
  };
  const table: Record<string, Json> = { [READ]: {}, [WRITE]: {}, ...options.tools };
  const { egress: out, tools: _, ...rest } = options;
  // A method of a real Egress needs its object.
  const llm = out?.llm;
  const all: DispatchOptions = {
    approvals,
    questions,
    memory,
    registry: {
      active: (kind) => {
        if (flags.registryThrows === kind) throw new Error("synthetic registry failure");
        return registry.active(kind);
      },
    },
    secret: () => undefined,
    newId,
    // The start that the cassettes have.
    clock: () => ({ now: Date.parse("2026-01-01T00:00:00Z"), timeZone: "Etc/UTC" }),
    egress: {
      llm: llm
        ? (req, child) => llm.call(out, req, child)
        : async (_request, child) => {
            children.push(child);
            return new Response(null, { status: 503 });
          },
      routing: out && "routing" in out ? out.routing : RUN.routing,
    },
    onStart: (run, brief) => {
      started.push([run, brief]);
    },
    onPause: (runId, state) => {
      if (flags.pauseThrows) throw new Error("synthetic disk failure");
      paused.push({ runId, state });
    },
    onResume: () => {},
    onReturn: () => {},
    onCount: () => {},
    beside: undefined,
    onEnd: (run, end) => {
      finals.push(run);
      ended.push([run.id, end]);
    },
    ...rest,
    tools: new Map(Object.entries(table).map(([name, over]) => tool(name, over))),
  };
  const dispatch = host.dispatch?.(all, { store, log }) ?? new Dispatch(all);
  /** Puts an object in force and gives its reference. An active version of the same object is deprecated. */
  const activate = (
    kind: "permission" | "hook" | "agent" | "pack",
    body: Json,
    over: Json = {},
  ) => {
    const id = `o${newId().toLowerCase()}`;
    const claim = { kind, id, version: "1.0.0", author: "user", body, ...over };
    const object = { ...claim, state: "draft", content_hash: contentHash(claim) };
    const ref = registry.submit(object, claim.author as RegistryAuthor);
    for (const to of ["validated", "shadow", "active"] as const) {
      registry.changeState(ref, to, "user");
    }
    return ref;
  };
  /** Puts an agent definition in force. The vendor's, so that its prompt leaves the mark of a run alone. */
  const agent = (id: string, prompt: unknown = RUN.instructions, over: Json = {}) =>
    activate("agent", { prompt }, { id, author: "vendor", ...over });
  /** Puts the harness prompt in force, as the core pack does. */
  const pack = (prompt: unknown = RUN.harness, over: Json = {}) =>
    activate(
      "pack",
      { system: [{ name: "harness", prompt }] },
      { id: "core", author: "vendor", ...over },
    );
  if (registry.active("pack").length === 0) pack();
  // A second hostd on the same store has what the first one stored.
  const planner = host.store ? "" : agent(RUN.agent);
  const connect = () => new Wire(dispatch);
  /** A connection with one accepted run. */
  const running = async (granted: Partial<RunScope> = {}, over: Partial<RunRequest> = {}) => {
    const wire = connect();
    return { wire, ...(await wire.start(request(over, granted))) };
  };
  /** The run as the gateway sees it, for its `begin`. Needs the setup's own egress, and a running run. */
  const gate = async (wire: Wire, handle: string): Promise<CallingRun> => {
    const params = { handle, call_id: newId(), job: "main_agent", tier: "small", body: "{}" };
    wire.post("model.call", params);
    await wire.answer();
    const run = children.at(-1)?.run(handle);
    if (!run) throw new Error("the gateway knows no such run");
    return run;
  };
  /** One finished model request of the run that cost `usd`. */
  const model = async (wire: Wire, handle: string, usd = 0.25) => {
    const charge = (await gate(wire, handle)).begin(true);
    if (!charge) throw new Error("the run may make no request");
    charge(usd);
  };
  const node = { dispatch, approvals, questions, registry, memory, activate, agent, pack, planner };
  const seen = { ran, paused, started, ended, finals, flags };
  return { ...node, ...seen, connect, running, gate, model, options: all, store, log };
}
export type Node = Awaited<ReturnType<typeof setup>>;

/** Two ends of a socket: raw bytes, with no framing of their own. */
function pair(): [Duplex, Duplex] {
  const ends: Duplex[] = [];
  const end = (peer: number) => {
    let over = false;
    const finish = () => {
      if (!over) ends[peer]?.push(null);
      over = true;
    };
    return new Duplex({
      allowHalfOpen: false,
      read() {},
      write(chunk, _, done) {
        if (!over && !ends[peer]?.destroyed) ends[peer]?.push(chunk);
        done();
      },
      final(done) {
        finish();
        done();
      },
      destroy(error, done) {
        finish();
        done(error);
      },
    });
  };
  ends.push(end(1), end(0));
  return ends as [Duplex, Duplex];
}

const rpc = (body: Json) => ({ jsonrpc: "2.0", ...body });

/** The agent's end of one connection. */
export class Wire {
  readonly conn;
  readonly socket: Duplex;
  readonly received: Buffer[] = [];
  readonly closed: Promise<void>;
  #frames: Frame[] = [];
  #waiting: (() => void) | undefined;
  #over = false;
  #id = 0;

  constructor(dispatch: Dispatch) {
    const [host, agent] = pair();
    this.socket = agent;
    this.conn = dispatch.connect(host);
    let rest = Buffer.alloc(0);
    agent.on("data", (chunk: Buffer) => {
      this.received.push(chunk);
      rest = Buffer.concat([rest, chunk]);
      for (let at = rest.indexOf(10); at >= 0; at = rest.indexOf(10)) {
        this.#frames.push(JSON.parse(rest.subarray(0, at).toString("utf8")));
        rest = rest.subarray(at + 1);
      }
      this.#waiting?.();
    });
    this.closed = new Promise((resolve) => {
      const done = () => {
        this.#over = true;
        this.#waiting?.();
        resolve();
      };
      agent.on("end", done).on("close", done);
    });
  }

  write(data: string | Buffer) {
    this.socket.write(data);
  }
  send(frame: Json) {
    this.write(`${JSON.stringify(frame)}\n`);
  }
  async next(): Promise<Frame> {
    while (this.#frames.length === 0) {
      if (this.#over) throw new Error("the host closed the connection");
      await new Promise<void>((resolve) => {
        this.#waiting = resolve;
      });
    }
    return this.#frames.shift();
  }
  /** The next request from the host, past any event. */
  async hostRequest(): Promise<Frame> {
    let frame = await this.next();
    while (frame.method === undefined || frame.id === undefined) frame = await this.next();
    return frame;
  }
  /** The next answer from the host: its result, or the whole error frame. */
  async answer(): Promise<Frame> {
    let frame = await this.next();
    while (frame.method !== undefined) frame = await this.next();
    return frame.result ?? frame;
  }
  ack(id: number) {
    this.send(rpc({ id, result: { status: "ack" } }));
  }
  /** Sends a request without waiting; returns its id. */
  post(method: string, params: Json, id = ++this.#id): number {
    this.send(rpc({ id, method, params }));
    return id;
  }
  call(handle: string, tool: string, args: Json = ARGS, approval_id?: string) {
    this.post("tool.call", {
      handle,
      call_id: newId(),
      tool,
      args,
      ...(approval_id && { approval_id }),
    });
    return this.answer();
  }
  usage(handle: string) {
    const params = { handle, input_tokens: 120, output_tokens: 40 };
    this.send(rpc({ method: "run.usage", params }));
  }
  pause(handle: string, state = "synthetic state") {
    this.post("run.pause", { handle, state });
    return this.answer();
  }
  finish(handle: string) {
    this.post("run.finish", { handle, outcome: "completed", summary: "Synthetic plan drafted." });
    return this.answer();
  }
  /** Accepts the run.start or run.resume that `sent` has put on the wire. */
  async accept<T>(sent: Promise<T>) {
    // When `sent` is refused before anything goes out, so is this.
    const refused = sent.then(() => new Promise<never>(() => {}));
    const frame = await Promise.race([this.hostRequest(), refused]);
    this.ack(frame.id);
    await sent;
    return frame.params;
  }
  async start(run: RunRequest = request()) {
    const sent = this.conn.start(run);
    const params = await this.accept(sent);
    return { runId: await sent, handle: params.handle as string, params };
  }
  resume(runId: string, approvalId: string = newId()) {
    const call_hash = `sha256:${"0".repeat(64)}`;
    const how = { approvalId, callHash: call_hash, decision: "approved" as const };
    return this.accept(this.conn.resume(runId, { ...how, state: "synthetic state" }));
  }
}
