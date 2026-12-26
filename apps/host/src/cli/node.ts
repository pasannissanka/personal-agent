/** Puts the modules of hostd together: what every start does, and one question to the main agent. */
import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { LogCode, Logger } from "@hn/log";
import type { LocalEvent, LogEvent } from "@hn/spec-schema";
import { Egress, loadProviders } from "../egress/index";
import { Approvals, approvalProjector } from "../harness/approvals/index";
import type { RunRequest } from "../harness/dispatch/index";
import { Memory, memoryProjector } from "../harness/memory/index";
import { runProjector, Sessions } from "../harness/sessions/index";
import type { LaunchedChild } from "../launcher/index";
import { nodeTools } from "../mcp/server/index";
import { agentDefinition, coreChecks, installPack } from "../registry/core-pack";
import { Registry, registryProjector } from "../registry/index";
import { type Firing, Scheduler, scheduleProjector } from "../scheduler/index";
import { EventLog, entityProjector, openStore, type Store, StoreError } from "../store/index";
import { loadNodeKeys, type NodeKeyOptions, type NodeKeys, Vault } from "../vault/index";

const MAIN_AGENT = "coordinator";
/** An event of a kind that has no projector is refused, so all of them are here. */
const PROJECTORS = [
  entityProjector,
  registryProjector,
  approvalProjector,
  runProjector,
  memoryProjector,
  scheduleProjector,
];
const SQLITE_BUSY = 5;
/** How long agentd may take to end a cancelled run by itself. */
const CANCEL_MS = 3000;
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

type CliErrorCode =
  | "cli.node_in_use"
  | "cli.no_routing"
  | "cli.no_agent"
  | "cli.busy"
  | "cli.no_node"
  | "cli.bad_setting";

/** Messages are for the owner's terminal and hold nothing from a run (C-26). */
export class CliError extends Error {
  override readonly name = "CliError";
  readonly code: CliErrorCode;

  constructor(code: CliErrorCode, detail: string) {
    super(`${code}: ${detail}`);
    this.code = code;
  }
}

export interface LogOptions {
  /** Holds the database, its key file, the model routing and the model providers. Created when missing. */
  dataDir: string;
  log: Logger;
  keys?: Pick<NodeKeyOptions, "newKey" | "credentials" | "keychain">;
}

export interface NodeOptions extends LogOptions {
  /** The port of a llama-server on this machine. */
  llamaServerPort?: number;
  /** Starts an agentd in its jail. */
  launch: () => Promise<Pick<LaunchedChild, "socket" | "stop"> & { exited: Promise<unknown> }>;
}

export type Answer =
  | { outcome: "completed"; text: string }
  | { outcome: "failed"; code: string }
  /** By `cancel`. */
  | { outcome: "cancelled" }
  /** It, or a subagent, waits for these approvals. */
  | { outcome: "paused"; approvals: string[] };

export interface AskOptions {
  /**
   * Whether the user typed all of the text. Any other text, such as a file, counts as untrusted (C-19) and as
   * local_only, so that it reaches no cloud model (C-04).
   */
  typed: boolean;
  /** Called once agentd has accepted the run, before its end. */
  onStarted?: (runId: string) => void;
  /** Called for each model call and tool call, of a subagent too. The first can come before `onStarted`. */
  onStep?: (step: Step) => void;
}

type Progress = Extract<LocalEvent, { method: "run.progress" }>["params"];
/** Which agent works, and what it does. Never what it says (C-26). */
export type Step = Omit<Progress, "run_id">;

export type Jobs = Readonly<Record<string, (firing: Firing) => void | Promise<void>>>;
export type HostNode = Awaited<ReturnType<typeof openNode>>;

/** The marks of a question. The main agent's job may see words of the user (model routing, C-04). */
export const marksOf = (typed: boolean): Pick<RunRequest, "briefClass" | "briefTrusted"> =>
  // Only here, where the user typed the text. A trigger or a file must not say this (C-19).
  typed ? { briefClass: "pseudonymizable", briefTrusted: true } : { briefClass: "local_only" };

function ulid(time: number): string {
  let head = "";
  for (let rest = time; head.length < 10; rest = Math.floor(rest / 32)) {
    head = CROCKFORD.charAt(rest % 32) + head;
  }
  return head + Array.from(randomBytes(16), (byte) => CROCKFORD.charAt(byte % 32)).join("");
}

/** Ids and times for events, later than every event in the log even when the machine's clock went back. */
function stamper(store: Store): () => Pick<LogEvent, "id" | "clock"> {
  const last = store.get("SELECT body FROM event ORDER BY seq DESC LIMIT 1");
  let { physical, logical, node } = last
    ? (JSON.parse(String(last.body)) as LogEvent).clock
    : { physical: 0, logical: 0, node: `node-${randomBytes(8).toString("hex")}` };
  return () => {
    const now = Date.now();
    logical = now > physical ? 0 : logical + 1;
    physical = Math.max(now, physical);
    return { id: ulid(physical), clock: { physical, logical, node } };
  };
}

/** The code of one of our typed errors, such as `store.closed`, and not of a system error, such as `EACCES`. */
export function codeOf(error: unknown): LogCode | undefined {
  const code = error instanceof Error && "code" in error ? error.code : undefined;
  return typeof code === "string" && /^[a-z]+\.[a-z_]+$/.test(code) ? (code as LogCode) : undefined;
}

/**
 * Two hostds on one database would each end the runs of the other as left over from a crash. The lock is an open
 * transaction on a database of its own: the OS drops it with the process.
 */
async function lockDirectory(dataDir: string, platform: NodeKeys): Promise<Store> {
  let lock: Store | undefined;
  try {
    lock = await openStore({ path: join(dataDir, "lock.db"), platform, migrations: [] });
    lock.run("BEGIN IMMEDIATE");
    return lock;
  } catch (error) {
    lock?.close();
    const isBusy = error instanceof StoreError && ((error.sqliteCode ?? 0) & 0xff) === SQLITE_BUSY;
    throw isBusy
      ? new CliError("cli.node_in_use", "another hostd uses this data directory")
      : error;
  }
}

/** The event log and its state, for this process alone. */
export async function openLog({ dataDir, log: logger, keys: where }: LogOptions) {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const path = join(dataDir, "node.db");
  const keys = await loadNodeKeys({ databasePath: path, ...where });
  // It protects a copied database, not one that is taken together with its key (ADR-0037).
  if (keys.source === "file") logger.warn("vault.key_in_file");
  const lock = await lockDirectory(dataDir, keys);
  try {
    const store = await openStore({ path, platform: keys });
    const close = () => {
      store.close();
      lock.close();
    };
    return { keys, store, log: new EventLog(store, PROJECTORS), close };
  } catch (error) {
    lock.close();
    throw error;
  }
}

/** One hostd. No agentd can connect before this has resolved, so none before the runs are recovered (ADR-0043). */
export async function openNode(options: NodeOptions) {
  const base = await openLog(options);
  try {
    return await build(options, base);
  } catch (error) {
    base.close();
    throw error;
  }
}

async function build(options: NodeOptions, base: Awaited<ReturnType<typeof openLog>>) {
  const { log: logger, dataDir, llamaServerPort } = options;
  const { store, log } = base;
  const vault = await Vault.open(store, base.keys);
  const stamp = stamper(store);
  const on = { store, log, stamp };
  const onFault = (error: unknown) =>
    logger.error("host.fault", { error_code: codeOf(error) ?? "host.internal" });

  const registry = new Registry({ ...on, checks: coreChecks });
  installPack(registry);
  const memory = new Memory(on);
  const secret = (ref: string) => vault.get(ref);
  let providers: ReturnType<typeof loadProviders> = new Map();
  try {
    providers = loadProviders(join(dataDir, "model-providers.json"));
  } catch (error) {
    // The local tier needs none.
    onFault(error);
  }
  const egress = new Egress({
    store,
    routingFile: join(dataDir, "model-routing.json"),
    providers,
    // They have no configuration yet.
    mcpServers: new Map(),
    ...(llamaServerPort !== undefined && { llamaServerPort }),
    secret,
    now: Date.now,
    onFault,
  });

  /** Of the one question that is open. Every run that works now belongs to it. */
  let answer: ((answer: Answer) => void) | undefined;
  let onStep: AskOptions["onStep"];
  const approvals = new Approvals(on);
  const sessions = new Sessions({
    ...on,
    dispatch: {
      registry,
      approvals,
      tools: new Map(
        [...nodeTools({ memory, agent: (id) => agentDefinition(registry, id) })].map(
          ([name, tool]) => [
            name,
            {
              ...tool,
              run: (args, context) => {
                onStep?.({ agent: context.run.agent, step: { kind: "tool", tool: name } });
                return tool.run(args, context);
              },
            },
          ],
        ),
      ),
      egress: {
        get routing() {
          return egress.routing;
        },
        llm: (request, runs) => {
          const run = runs.run(request.headers.get("x-hn-run") ?? "");
          const agent = run && sessions.dispatch.record(run.id)?.agent;
          if (agent) onStep?.({ agent, step: { kind: "model" } });
          return egress.llm(request, runs);
        },
      },
      secret,
      newId: () => stamp().id,
      // Also when a subagent waits: nobody can approve from here yet.
      onPause: (runId) => {
        const waiting = approvals.pending().filter((approval) => approval.runId === runId);
        // agentd can also pause without a call that waits. Then nobody can let the run go on.
        if (waiting.length === 0) answer?.({ outcome: "failed", code: "run.stopped" });
        else answer?.({ outcome: "paused", approvals: waiting.map(({ id }) => id) });
      },
      onEnd: (run, end) => {
        if (run.parentId !== undefined) return;
        if (end.by === "agent" && end.outcome === "completed") {
          answer?.({ outcome: "completed", text: end.summary ?? "" });
        } else if (run.id === current?.id && current.isCancelled) {
          answer?.({ outcome: "cancelled" });
        } else {
          const code = (end.by === "agent" && end.error_code) || "run.stopped";
          answer?.({ outcome: "failed", code });
        }
      },
      onFault,
    },
  });
  const { lost } = sessions.recover();
  if (lost.length > 0) logger.warn("run.lost_at_restart", { count: lost.length });

  const unusable = new Set<string>();
  const scheduler = new Scheduler({
    ...on,
    now: Date.now,
    onUnusable: (id) => {
      // Said once, not at every tick.
      if (!unusable.has(id)) logger.error("scheduler.unusable", { schedule_id: id });
      unusable.add(id);
    },
  });

  let isClosed = false;
  let child: Awaited<ReturnType<NodeOptions["launch"]>> | undefined;
  let asked: Promise<Answer> | undefined;
  /** The run of the open question, once agentd has accepted it. */
  let current: { id: string; isCancelled: boolean; cancel: () => Promise<void> } | undefined;
  let trial: Promise<string | undefined> | undefined;

  /** The code of what keeps an agent from starting on this machine. */
  async function tryLaunch(): Promise<string | undefined> {
    try {
      const tried = await options.launch();
      await tried.stop();
      await tried.exited;
      return undefined;
    } catch (error) {
      return codeOf(error) ?? "host.internal";
    }
  }

  async function run(text: string, { typed, ...told }: AskOptions): Promise<Answer> {
    const definition = agentDefinition(registry, MAIN_AGENT);
    if (!definition) throw new CliError("cli.no_agent", "the main agent is not in force");
    if (egress.routing?.status !== "active") {
      throw new CliError("cli.no_routing", "no active model-routing.json in the data directory");
    }
    child = await options.launch();
    try {
      // Closed while it started.
      if (isClosed || !child.socket) return { outcome: "failed", code: "run.stopped" };
      const over = new Promise<Answer>((resolve) => {
        answer = resolve;
      });
      onStep = told.onStep;
      const connection = sessions.dispatch.connect(child.socket);
      const id = await connection.start({
        agent: MAIN_AGENT,
        ...definition,
        brief: text,
        ...marksOf(typed),
      });
      current = { id, isCancelled: false, cancel: () => connection.cancel(id, "user") };
      told.onStarted?.(id);
      return await over;
    } finally {
      answer = undefined;
      onStep = undefined;
      current = undefined;
      await child.stop();
      await child.exited;
      child = undefined;
    }
  }

  return {
    store,
    log,
    registry,
    memory,
    scheduler,
    sessions,

    /** The model routing in force, as the file says. */
    get routing() {
      return egress.routing;
    },

    /** Asks the main agent. Rejects when no run could start. */
    async ask(text: string, options: AskOptions): Promise<Answer> {
      if (asked) throw new CliError("cli.busy", "one question at a time");
      asked = run(text, options);
      try {
        return await asked;
      } finally {
        asked = undefined;
      }
    },

    /** Stops the open question, if this is its run. `ask` then resolves. */
    cancel(runId: string): boolean {
      const [run, agentd] = [current, child];
      if (!run || !agentd || run.id !== runId) return false;
      run.isCancelled = true;
      const kill = () => void agentd.stop().catch(onFault);
      const timer = setTimeout(kill, CANCEL_MS);
      const clear = () => clearTimeout(timer);
      agentd.exited.then(clear, clear);
      run.cancel().catch(kill);
      return true;
    },

    /** Starts an agentd and stops it again. Gives the code of what went wrong. */
    async launchFault(): Promise<string | undefined> {
      if (current) return undefined;
      trial ??= tryLaunch().finally(() => {
        trial = undefined;
      });
      return trial;
    },

    /** Runs the job of every schedule that is due. Never rejects (ADR-0040). */
    async tick(jobs: Jobs = {}): Promise<void> {
      let due: Firing[] = [];
      try {
        due = scheduler.tick();
      } catch (error) {
        onFault(error);
      }
      await Promise.all(
        due.map(async (firing) => {
          const schedule_id = firing.id;
          const job = Object.hasOwn(jobs, firing.name) ? jobs[firing.name] : undefined;
          if (!job) {
            logger.error("scheduler.no_job", { schedule_id });
            return;
          }
          try {
            await job(firing);
          } catch (error) {
            const error_code = codeOf(error) ?? "host.internal";
            logger.error("scheduler.job_failed", { schedule_id, error_code });
          }
        }),
      );
    },

    /** Stops an open question first. */
    async close(): Promise<void> {
      isClosed = true;
      try {
        await child?.stop();
        await asked?.catch(() => {});
        await trial;
      } finally {
        base.close();
      }
    },
  };
}
