/** Puts the modules of hostd together: what every start does, and one question to the main agent. */
import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { Logger } from "@hn/log";
import type { LocalEvent, LogEvent } from "@hn/spec-schema";
import { type Dial, Egress } from "../egress/index";
import { Approvals, approvalProjector } from "../harness/approvals/index";
import type { AgentConnection, RunEnd, RunRequest } from "../harness/dispatch/index";
import { Memory, memoryProjector } from "../harness/memory/index";
import { Proposals } from "../harness/proposals/index";
import {
  NOT_TYPED,
  Questions,
  questionProjector,
  TYPED,
  type Answer as UserAnswer,
} from "../harness/questions/index";
import { runProjector, Sessions } from "../harness/sessions/index";
import { Solver, type SolverOptions } from "../harness/solver/index";
import { LaunchError, type LaunchedChild } from "../launcher/index";
import { nodeTools } from "../mcp/server/index";
import { agentDefinition, installPack, nodeChecks } from "../registry/core-pack";
import { Registry, registryProjector } from "../registry/index";
import { type Firing, Scheduler, scheduleProjector } from "../scheduler/index";
import { EventLog, entityProjector, openStore, type Store, StoreError } from "../store/index";
import { loadNodeKeys, type NodeKeyOptions, type NodeKeys, Vault } from "../vault/index";
import { CliError, codeOf } from "./errors";
import { routingFile } from "./models";
import { readSettings } from "./settings";
import { Setups } from "./setups";

export { CliError, codeOf } from "./errors";

const MAIN_AGENT = "coordinator";
/** An event of a kind that has no projector is refused, so all of them are here. */
const PROJECTORS = [
  entityProjector,
  registryProjector,
  approvalProjector,
  questionProjector,
  runProjector,
  memoryProjector,
  scheduleProjector,
];
const SQLITE_BUSY = 5;
/** How long agentd may take to end a cancelled run by itself. */
const CANCEL_MS = 3000;
/** How often a decision is offered to an agentd before it has to wait for the user or the next start. */
const MAX_TRIES = 3;
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

export interface LogOptions {
  /** Holds the database, its key file, the model routing and the model providers. Created when missing. */
  dataDir: string;
  log: Logger;
  keys?: Pick<NodeKeyOptions, "newKey" | "credentials" | "keychain">;
}

export interface NodeOptions extends LogOptions {
  /** The port of a llama-server on this machine. The one in the settings file wins, unless this one is fixed. */
  llamaServerPort?: number;
  /** A variable has set the port. */
  isPortFixed?: boolean;
  /** For tests. */
  dialRemote?: Dial;
  /** Starts an agentd in its jail. */
  launch: () => Promise<Pick<LaunchedChild, "socket" | "stop"> & { exited: Promise<unknown> }>;
  /** Has one engined in its jail answer a request. Without it no agent can use `solve`. */
  solve?: SolverOptions["run"];
}

export type Answer =
  | { outcome: "completed"; text: string }
  | { outcome: "failed"; code: string }
  /** By `cancel`. */
  | { outcome: "cancelled" }
  /** It, or a subagent, waits for these, or for an agentd that takes what the user decided or answered. */
  | { outcome: "paused"; approvals: string[]; questions: string[] };

/** Hears of a run and its subagents until the run has ended, also over a pause. */
export interface Watcher {
  /** The client, which hears everything once, however often it asks and decides. */
  key?: object;
  /** Called for each model call and tool call. */
  onStep?: (step: Step) => void;
  /** Called at every pause and at the end. */
  onAnswer?: (answer: Answer) => void;
}

export interface AskOptions extends Watcher {
  /**
   * Whether the user typed all of the text. Any other text, such as a file, counts as untrusted (C-19) and as
   * local_only, so that it reaches no cloud model (C-04).
   */
  typed: boolean;
  /** The conversation to go on with. Without it a new one starts. */
  conversation?: string | undefined;
  /** Called once agentd has accepted the run, before its end. */
  onStarted?: (runId: string) => void;
}

type Progress = Extract<LocalEvent, { method: "run.progress" }>["params"];
/** Which agent works, and what it does. Never what it says (C-26). */
export type Step = Omit<Progress, "run_id">;

export type Jobs = Readonly<Record<string, (firing: Firing) => void | Promise<void>>>;
export type HostNode = Awaited<ReturnType<typeof openNode>>;

type Child = Awaited<ReturnType<NodeOptions["launch"]>>;
type Go = (connection: AgentConnection) => Promise<void>;
/** One question, or the rest of one, while an agentd works on it. */
interface Work {
  /** Its run, once that is stored. */
  root: string | undefined;
  /** The conversation that it goes on with. */
  readonly conversation: string | undefined;
  readonly watcher: Watcher;
  unwatch: () => void;
  /** The gateway with the setup that it began with. */
  egress: Egress;
  child?: Child | undefined;
  connection?: AgentConnection | undefined;
  isAccepted: boolean;
  isCancelled: boolean;
  /** Once an agentd has taken the run. */
  accepted: ReturnType<typeof Promise.withResolvers<void>>;
  /** What the runs report. */
  over: ReturnType<typeof Promise.withResolvers<Answer | "paused">>;
  done: Promise<Answer>;
}

function answerOf(end: RunEnd, isCancelled: boolean): Answer {
  if (end.by === "agent" && end.outcome === "completed") {
    return { outcome: "completed", text: end.summary ?? "" };
  }
  if (isCancelled) return { outcome: "cancelled" };
  return { outcome: "failed", code: (end.by === "agent" && end.error_code) || "run.stopped" };
}

/** The marks of a question. The main agent's job may see words of the user (model routing, C-04). */
export const marksOf = (typed: boolean): Pick<RunRequest, "briefClass" | "briefTrusted"> =>
  // Only here, where the user typed the text. A trigger or a file must not say this (C-19).
  typed
    ? { briefClass: TYPED.dataClass, briefTrusted: TYPED.trusted }
    : { briefClass: NOT_TYPED.dataClass };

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

/** For the user: hn-jail's own code when it refused, such as `jail.userns_blocked`, because that names the cause. */
export function launchCodeOf(error: unknown): string | undefined {
  const jailCode = error instanceof LaunchError ? error.jailCode : undefined;
  return jailCode && /^[a-z-]{1,40}$/.test(jailCode)
    ? `jail.${jailCode.replaceAll("-", "_")}`
    : codeOf(error);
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
  const { log: logger, dataDir, llamaServerPort, isPortFixed, dialRemote } = options;
  const { store, log } = base;
  const vault = await Vault.open(store, base.keys);
  const stamp = stamper(store);
  const on = { store, log, stamp };
  const onFault = (error: unknown) =>
    logger.error("host.fault", { error_code: codeOf(error) ?? "host.internal" });

  const memory = new Memory(on);
  const proposals = new Proposals(on);
  const solver = options.solve && new Solver({ store, run: options.solve, onFault });
  const tools = nodeTools({
    memory,
    store,
    proposals,
    ...(solver && { solver }),
    agent: (id) => agentDefinition(registry, id),
  });
  const registry = new Registry({ ...on, checks: nodeChecks(() => new Set(tools.keys())) });
  installPack(registry);
  const secret = (ref: string) => vault.get(ref);
  let isClosed = false;
  /** The one question that is open. Every run that works now belongs to it. */
  let work: Work | undefined;
  const setups = new Setups({
    dataDir,
    vault,
    fixedPort: isPortFixed ? llamaServerPort : undefined,
    defaultPort: llamaServerPort,
    settings: () => readSettings(dataDir),
    nodeKeyPlace: base.keys.source === "credential" ? undefined : base.keys.source,
    gateway: (models) => {
      const gateway = {
        store,
        routingFile: routingFile(dataDir),
        providers: models.providers,
        // They have no configuration yet.
        mcpServers: new Map(),
        secret,
        now: Date.now,
        ...(dialRemote && { dialRemote }),
        onFault,
      };
      return new Egress(gateway, models);
    },
    onFault,
    onChange: (egress) => {
      if (work) work.egress = work.egress.within(egress);
    },
    hasRun: () => work !== undefined,
  });
  /** A question goes on with the setup that it began with, also in its subagents (ADR-0055). */
  const egressNow = () => work?.egress ?? setups.egress;
  /** Who hears of a question, by its run. */
  const watchers = new Map<string, Map<object, Watcher>>();
  /** Gives what takes this watcher away again. */
  const watch = (root: string, watcher: Watcher): (() => void) => {
    const all = watchers.get(root) ?? new Map<object, Watcher>();
    watchers.set(root, all);
    const key = watcher.key ?? watcher;
    if (all.has(key)) return () => {};
    all.set(key, watcher);
    return () => void all.delete(key);
  };
  const tell = (root: string, answer: Answer) => {
    const all = watchers.get(root);
    if (answer.outcome !== "paused") watchers.delete(root);
    for (const watcher of all?.values() ?? []) watcher.onAnswer?.(answer);
  };
  const tellStep = (runId: string, step: Step) => {
    for (const watcher of watchers.get(sessions.rootOf(runId))?.values() ?? []) {
      watcher.onStep?.(step);
    }
  };
  /** `waiting` is the run whose answer may be kept: the root, or a subagent of it. */
  const pausedAnswer = (root: string, waiting = root): Answer => {
    const kept = sessions.decided(waiting) ?? "";
    const idsIn = (waits: Pick<Approvals, "pending" | "get"> | Questions) => [
      ...waits.pending().flatMap(({ id, runId }) => (sessions.rootOf(runId) === root ? [id] : [])),
      ...(waits.get(kept) ? [kept] : []),
    ];
    return { outcome: "paused", approvals: idsIn(approvals), questions: idsIn(questions) };
  };
  const approvals = new Approvals(on);
  const questions = new Questions(on);
  const sessions = new Sessions({
    ...on,
    dispatch: {
      registry,
      approvals,
      questions,
      tools: new Map(
        [...tools].map(([name, tool]) => [
          name,
          {
            ...tool,
            run: (args, context) => {
              tellStep(context.runId, {
                agent: context.run.agent,
                step: { kind: "tool", tool: name },
              });
              return tool.run(args, context);
            },
          },
        ]),
      ),
      egress: {
        get routing() {
          return egressNow().routing;
        },
        llm: (request, runs) => {
          const run = runs.run(request.headers.get("x-hn-run") ?? "");
          const agent = run && sessions.dispatch.record(run.id)?.agent;
          if (run && agent) tellStep(run.id, { agent, step: { kind: "model" } });
          return egressNow().llm(request, runs);
        },
      },
      secret,
      newId: () => stamp().id,
      onStart: (run) => {
        if (run.parentId !== undefined || !work) return;
        work.root = run.id;
        work.unwatch = watch(run.id, work.watcher);
      },
      onPause: (runId) => {
        const now = work;
        if (!now || sessions.rootOf(runId) !== now.root) return;
        if (runId === now.root) now.over.resolve("paused");
        // Later, because agentd has to hear first that its pause is stored.
        else setImmediate(() => void pausedBelow(now, runId).catch(onFault));
      },
      onEnd: (run, end) => {
        if (run.parentId !== undefined) return;
        const isOpen = work?.root === run.id;
        const answer = answerOf(end, isOpen && work?.isCancelled === true);
        if (isOpen) work?.over.resolve(answer);
        else tell(run.id, answer);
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

  let trial: Promise<string | undefined> | undefined;

  /** The code of what keeps an agent from starting on this machine. */
  async function tryLaunch(): Promise<string | undefined> {
    try {
      const tried = await options.launch();
      await tried.stop();
      await tried.exited;
      return undefined;
    } catch (error) {
      return launchCodeOf(error) ?? "host.internal";
    }
  }

  /** Whether the user has decided or answered something that the run has not heard. */
  const isDecided = (runId: string) =>
    sessions.dispatch.isPaused(runId) && sessions.decided(runId) !== undefined;

  /** Offers a stored decision or answer again when nobody took it. The last failure is thrown. */
  async function insist<T>(now: Work, runId: string, offer: () => Promise<T>): Promise<T> {
    for (let tries = 1; ; tries++) {
      try {
        return await offer();
      } catch (error) {
        if (isClosed || now.isCancelled) throw error;
        const error_code = codeOf(error) ?? "host.internal";
        logger.warn("run.resume_failed", { run_id: runId, count: tries, error_code });
        if (tries >= MAX_TRIES || !isDecided(runId)) throw error;
      }
    }
  }

  /** A subagent waits. Its parent runs on in the same agentd, so that one is kept (ADR-0043). */
  async function pausedBelow(now: Work, runId: string): Promise<void> {
    const { root, connection } = now;
    if (work !== now || !root || !connection || !sessions.dispatch.isPaused(runId)) return;
    if (!isDecided(runId)) {
      tell(root, pausedAnswer(root));
      return;
    }
    // The user was faster than agentd.
    try {
      await insist(now, runId, () => sessions.resume(connection, runId));
    } catch (error) {
      onFault(error);
      // Nobody could let it go on any more.
      await now.child?.stop();
    }
  }

  /** Lets one fresh agentd work until the question is over or waits. Rejects when it did not take the run. */
  async function perform(now: Work, go: Go): Promise<Answer | "paused"> {
    now.over = Promise.withResolvers();
    const child = await options.launch();
    now.child = child;
    try {
      if (isClosed || now.isCancelled || !child.socket) {
        throw new CliError("cli.stopping", "stopped while agentd started");
      }
      const connection = sessions.dispatch.connect(child.socket);
      now.connection = connection;
      await go(connection);
      now.isAccepted = true;
      now.accepted.resolve();
      return await now.over.promise;
    } finally {
      now.connection = undefined;
      await child.stop();
      await child.exited;
      now.child = undefined;
    }
  }

  /** Ends a cancelled run that no agentd has. Else the next start would run the call that the user approved. */
  function endCancelled({ root, isCancelled }: Work): boolean {
    if (!isCancelled || !root || !sessions.dispatch.isPaused(root)) return false;
    sessions.dispatch.expire(root);
    return true;
  }

  async function settle(now: Work, begin: () => Promise<Answer | "paused">): Promise<Answer> {
    let answer = await begin();
    const { root } = now;
    if (!root) throw new Error("a run without a record");
    // Decided before the pause arrived.
    while (answer === "paused" && !isClosed && !now.isCancelled && isDecided(root)) {
      answer = await resumeRoot(now, root);
    }
    if (answer !== "paused") return answer;
    if (endCancelled(now)) return { outcome: "cancelled" };
    // The host can end a paused run.
    const isPaused = sessions.dispatch.isPaused(root);
    return isPaused ? pausedAnswer(root) : { outcome: "failed", code: "run.stopped" };
  }

  const resumeRoot = (now: Work, root: string) =>
    insist(now, root, () => perform(now, (connection) => sessions.resume(connection, root)));

  /** Carries a paused question on. */
  const carryOn = (now: Work, root: string) => settle(now, () => resumeRoot(now, root));

  /** Makes this the open question. Everyone who watches hears the answer, also when nobody waits for the promise. */
  function open(
    watcher: Watcher,
    body: (now: Work) => Promise<Answer>,
    { root, conversation }: Partial<Pick<Work, "root" | "conversation">> = {},
  ): Work {
    const unwatch = root === undefined ? () => {} : watch(root, watcher);
    const now: Work = {
      root,
      conversation,
      watcher,
      unwatch,
      egress: setups.egress,
      isAccepted: false,
      isCancelled: false,
      accepted: Promise.withResolvers(),
      over: Promise.withResolvers(),
      done: Promise.resolve({ outcome: "failed", code: "run.stopped" }),
    };
    work = now;
    const cancelled = (error: unknown): Answer => {
      if (endCancelled(now)) return { outcome: "cancelled" };
      throw error;
    };
    now.done = body(now)
      .catch(cancelled)
      .then(
        (answer) => {
          work = undefined;
          setups.release();
          if (now.root) tell(now.root, answer);
          return answer;
        },
        (error: unknown) => {
          work = undefined;
          setups.release();
          now.accepted.reject(error);
          // Who asked for this hears of the error itself.
          if (!now.isAccepted) now.unwatch();
          const isPaused = now.root !== undefined && sessions.dispatch.isPaused(now.root);
          if (now.root && !isPaused) {
            tell(now.root, { outcome: "failed", code: codeOf(error) ?? "host.internal" });
          } else if (now.root) {
            // What the user said is kept, so the run has not failed: its call can still run.
            tell(now.root, pausedAnswer(now.root));
          }
          throw error;
        },
      );
    // Each of them has at most one caller who waits.
    now.done.catch(() => {});
    now.accepted.promise.catch(() => {});
    return now;
  }

  function needRouting(): void {
    if (setups.egress.routing?.status === "active") return;
    throw new CliError("cli.no_routing", "no active model-routing.json in the data directory");
  }

  const noConversation = () => new CliError("cli.not_found", "there is no such conversation");
  /** Refuses one that is gone, or whose last question still runs or waits. */
  function needConversation(id: string): void {
    if (sessions.conversations.turns(id).length === 0) throw noConversation();
    if (sessions.conversations.openRun(id)) {
      throw new CliError("cli.busy", "the last question of the conversation is still open");
    }
  }

  /**
   * Stores the user's word on one call and lets its run go on: in a fresh agentd, or in the one that waits with a
   * subagent. Resolves with the run of the question once an agentd has taken the word, or will when its pause arrives.
   * A word that no agentd took is kept, and the same one again offers it again.
   */
  async function goOn(
    { runId, isPending, isSame }: { runId: string; isPending: boolean; isSame: boolean },
    keep: () => void,
    watcher: Watcher,
  ): Promise<string> {
    const root = sessions.rootOf(runId);
    const now = work?.root === root ? work : undefined;
    const isKept = isSame && isDecided(runId);
    const notPending = () => new CliError("cli.not_pending", "there is nothing to decide");
    // Without its parent, nobody would hear what a subagent has done.
    if ((!isPending && !isKept) || (!now && runId !== root)) throw notPending();
    if (work && !now) throw new CliError("cli.busy", "one question at a time");
    needRouting();
    if (!isKept) keep();
    const unwatch = now ? watch(root, watcher) : () => {};
    const going = now ?? open(watcher, (it) => carryOn(it, root), { root });
    const { connection } = going;
    try {
      if (runId === root) await going.accepted.promise;
      else if (connection && sessions.dispatch.isPaused(runId)) {
        await insist(going, runId, () => sessions.resume(connection, runId));
      }
      return root;
    } catch (error) {
      unwatch();
      // Not kept when the run has ended meanwhile.
      if (isDecided(runId)) {
        // For the root, `open` has told them.
        if (runId !== root) tell(root, pausedAnswer(root, runId));
        throw error;
      }
      throw isClosed ? new CliError("cli.stopping", "stopped before it was taken") : notPending();
    }
  }

  /** What waits for the user and belongs to a run that is still there. */
  const withRun = <T extends { runId: string }>(waits: readonly T[]) =>
    waits.flatMap((wait) => {
      const run = sessions.dispatch.record(wait.runId);
      return run ? [{ ...wait, root: sessions.rootOf(run.id), run }] : [];
    });

  return {
    store,
    log,
    registry,
    memory,
    proposals,
    scheduler,
    sessions,
    setups,
    /** Logs the code of an error, and nothing else of it (C-26). */
    fault: onFault,

    /** The model routing in force. */
    get routing() {
      return setups.egress.routing;
    },

    /** What paid model calls may cost and have cost. Undefined when the sums cannot be read. */
    budget() {
      try {
        return setups.egress.budget();
      } catch (error) {
        onFault(error);
        return undefined;
      }
    },

    /**
     * Asks the main agent. Rejects when no run could start. Resolves at the first pause or at the end; what comes after
     * a pause goes to `onAnswer`.
     */
    async ask(
      text: string,
      { typed, conversation, onStarted, ...watcher }: AskOptions,
    ): Promise<Answer> {
      if (conversation !== undefined) needConversation(conversation);
      if (work) throw new CliError("cli.busy", "one question at a time");
      const definition = agentDefinition(registry, MAIN_AGENT);
      if (!definition) throw new CliError("cli.no_agent", "the main agent is not in force");
      needRouting();
      const first = Promise.withResolvers<Answer>();
      const onAnswer = (answer: Answer) => {
        first.resolve(answer);
        watcher.onAnswer?.(answer);
      };
      const request = { agent: MAIN_AGENT, ...definition, brief: text, ...marksOf(typed) };
      const go: Go = async (connection) => {
        const id = await connection.start({ ...request, conversation: conversation ?? null });
        onStarted?.(id);
      };
      const { done } = open(
        { key: watcher, ...watcher, onAnswer },
        (now) => settle(now, () => perform(now, go)),
        { conversation },
      );
      return Promise.race([first.promise, done]);
    },

    /**
     * From now on nobody is shown the conversation and no model gets it. A run of it that waits for the user ends. It
     * erases nothing: the texts stay in the event log, and approvals, questions and saved memory stay as they are.
     */
    deleteConversation(id: string): void {
      const { conversations } = sessions;
      const open = conversations.openRun(id);
      // Also while agentd starts, when the run is not stored yet.
      const isBusy = work && (work.conversation === id || (open && work.root === open));
      if (conversations.turns(id).length === 0) throw noConversation();
      if (isBusy) throw new CliError("cli.busy", "a run of the conversation goes on");
      if (open) sessions.dispatch.expire(open);
      conversations.delete(id);
    },

    /** Approves or rejects one call (C-13). See `goOn`. */
    async decide(
      id: string,
      decision: "approved" | "rejected",
      watcher: Watcher = {},
    ): Promise<string> {
      const approval = approvals.get(id);
      if (!approval) throw new CliError("cli.not_found", "there is no such approval");
      const { runId, state } = approval;
      const word = { runId, isPending: state === "pending", isSame: state === decision };
      return goOn(word, () => approvals.decide(id, decision), watcher);
    },

    /** Answers one question. It never approves anything: no approval has the id of a question (C-13). See `goOn`. */
    async answer(id: string, answer: UserAnswer, watcher: Watcher = {}): Promise<string> {
      const question = questions.get(id);
      const isKnown =
        question &&
        (answer.kind === "text" || question.asked.choices?.[answer.index] !== undefined);
      if (!isKnown) throw new CliError("cli.not_found", "there is no such question or choice");
      const { runId, state } = question;
      const isSame = state === "answered" && isDeepStrictEqual(question.answer, answer);
      const word = { runId, isPending: state === "pending", isSame };
      return goOn(word, () => questions.answer(id, answer), watcher);
    },

    /** Offers what the user decided or answered before hostd stopped. Nobody hears the answers. Never rejects. */
    async resumeDecided(): Promise<void> {
      for (const id of sessions.waiting()) {
        while (work && !isClosed) await work.done.catch(() => {});
        if (isClosed) return;
        if (!isDecided(id) || sessions.rootOf(id) !== id) continue;
        await open({}, (now) => carryOn(now, id), { root: id }).done.catch(() => {});
      }
    },

    /** The calls that wait for the user's approval, oldest first. */
    pending: () => withRun(approvals.pending()),

    /** The questions that wait for the user's answer, oldest first. */
    questions: () => withRun(questions.pending()),

    /** Stops the open question, if this is its run. `ask` then resolves. */
    cancel(runId: string): boolean {
      const [now, agentd, connection] = [work, work?.child, work?.connection];
      if (!now?.isAccepted || now.root !== runId) return false;
      now.isCancelled = true;
      // Between two of them. The next one does not get the run.
      if (!agentd || !connection) return true;
      const kill = () => void agentd.stop().catch(onFault);
      const timer = setTimeout(kill, CANCEL_MS);
      const clear = () => clearTimeout(timer);
      agentd.exited.then(clear, clear);
      connection.cancel(runId, "user").catch(kill);
      return true;
    },

    /** Starts an agentd and stops it again. Gives the code of what went wrong. */
    async launchFault(): Promise<string | undefined> {
      if (work?.isAccepted) return undefined;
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
      const solved = solver?.close();
      const changed = setups.close();
      try {
        await work?.child?.stop();
        await work?.done.catch(() => {});
        await trial;
        await solved;
        await changed;
      } finally {
        base.close();
      }
    },
  };
}
