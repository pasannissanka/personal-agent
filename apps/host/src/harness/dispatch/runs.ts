import { DataClass, type RunStarted } from "@hn/spec-schema";
import { childScope, mintScope } from "../permissions/index";
import { parseScope, type RunScope } from "../permissions/scope";
import type { OutputName } from "./answer";
import type { Definition } from "./definition";
import { machineClock, startedAt } from "./started";
import {
  DispatchError,
  type DispatchOptions,
  MAX_SUBAGENTS,
  type Over,
  type RunEnd,
  type RunRecord,
  type RunRequest,
} from "./types";

export interface Run {
  readonly id: string;
  readonly parent: Run | undefined;
  readonly agent: string;
  readonly definition: string;
  readonly tier: RunRecord["tier"];
  readonly scope: RunScope;
  turns: number;
  spent: number;
  mark: DataClass;
  untrusted: boolean;
  readonly started: RunStarted | undefined;
  readonly conversation: string | undefined;
  /** Calls are allowed only while it is running. */
  state: "running" | "paused" | "cancelled" | "ended";
  /** The connection that holds the run, and the one handle that is good there. */
  owner: object | undefined;
  handle: string | undefined;
  /** The spec of its last answer, as its definition names it. Undefined for plain text. */
  output: OutputName | undefined;
  /** Whether hostd has refused an answer of it. The next wrong one ends it. Not stored: after a restart nobody waits for it. */
  wasRefused: boolean;
  /** Its open model calls. */
  readonly modelCalls: Set<AbortController>;
  /** Tells the tool call that started this subagent. */
  onOver: ((over: Over) => void) | undefined;
}

/** The run stops running, and its open model calls stop with it. What they cost is charged at once, which can end it. */
export function halt(run: Run, state: "paused" | "cancelled"): void {
  run.state = state;
  stopCalls(run);
}

/** Stops the run's open model calls and charges what they cost, which can end the run. */
export function stopCalls(run: Run): void {
  for (const call of run.modelCalls) call.abort();
}

/** From most to least private. */
const CLASSES = DataClass.options;

export const isMorePrivate = (a: DataClass, b: DataClass): boolean =>
  CLASSES.indexOf(a) < CLASSES.indexOf(b);

export const mostPrivate = (classes: readonly DataClass[]): DataClass =>
  classes.reduce((a, b) => (isMorePrivate(b, a) ? b : a));

/** A mark only ever rises (C-04). */
export function raise(run: Run, dataClass: DataClass): void {
  run.mark = mostPrivate([run.mark, dataClass]);
}

export function recordOf(run: Run): RunRecord {
  const { id, parent, agent, definition, tier, scope, turns, spent, mark, untrusted } = run;
  const parentId = parent && { parentId: parent.id };
  const started = run.started && { started: run.started };
  const conversation = run.conversation !== undefined && { conversation: run.conversation };
  return {
    ...{ id, ...parentId, agent, definition, tier, scope, turns, spent, mark, untrusted },
    ...started,
    ...conversation,
  };
}

function* lineage(run: Run): Generator<Run> {
  for (let r: Run | undefined = run; r; r = r.parent) yield r;
}

/** The outermost paused run among the run and its ancestors. */
const pausedIn = (run: Run): Run | undefined =>
  [...lineage(run)].filter((r) => r.state === "paused").at(-1);

/** A call belongs to a turn, whether or not agentd has reported one yet. */
export const isOverspent = (run: Run): boolean =>
  Math.max(1, run.turns) > run.scope.maxTurns ||
  [...lineage(run)].some((r) => r.spent > r.scope.maxBudget);

export const isRunning = (run: Run): boolean => run.state === "running";

const unknownRun = () => new DispatchError("dispatch.unknown_run", "there is no such run");

type RunsOptions = Pick<
  DispatchOptions,
  "newId" | "clock" | "onCount" | "onEnd" | "onFault" | "beside"
>;

/** Every run that has not ended. */
export class Runs {
  readonly #runs = new Map<string, Run>();
  readonly #options: RunsOptions;

  constructor(options: RunsOptions) {
    this.#options = options;
  }

  get size(): number {
    return this.#runs.size;
  }

  has(id: string): boolean {
    return this.#runs.has(id);
  }

  get(id: string): Run {
    const run = this.#runs.get(id);
    if (!run) throw unknownRun();
    return run;
  }

  /** Whether `id` is the run itself, or shares its main agent. */
  isKin(run: Run, id: string): boolean {
    const other = this.#runs.get(id);
    return other !== undefined && [...lineage(other)].at(-1) === [...lineage(run)].at(-1);
  }

  ownedBy(owner: object): Run[] {
    return [...this.#runs.values()].filter((run) => run.owner === owner);
  }

  /** A new run. A subagent gets at most what its parent has left, and uses one of its parent's turns (C-11). */
  add(
    request: RunRequest,
    { hash: definition, dataClass }: Definition,
    owner: object,
    onOver?: Run["onOver"],
  ): Run {
    const { parentId, agent, tier, scope, briefClass, briefTrusted, conversation } = request;
    const parent = parentId === undefined ? undefined : this.get(parentId);
    if (parent && (parent.state !== "running" || parent.owner !== owner)) throw unknownRun();
    const siblings = [...this.#runs.values()].filter((r) => parent && r.parent === parent);
    if (siblings.length >= MAX_SUBAGENTS) {
      throw new DispatchError("dispatch.too_many_subagents", "others have to end first");
    }
    if (parent && parent.turns >= parent.scope.maxTurns) {
      throw new DispatchError("dispatch.out_of_turns", "the run has no turn left for a subagent");
    }
    const granted = parent ? childScope(this.#left(parent), scope) : mintScope(scope);
    // A brief can carry whatever the parent has seen.
    const mark = mostPrivate([dataClass, briefClass, ...(parent ? [parent.mark] : [])]);
    if (isMorePrivate(mark, granted.dataClearance)) {
      throw new DispatchError("dispatch.above_clearance", "it may not see its brief or prompt");
    }
    const started = startedAt((this.#options.clock ?? machineClock)());
    if (parent) this.spend(parent, 1, 0);
    const id = this.#options.newId();
    return this.#insert({
      id,
      parent,
      agent,
      definition,
      tier,
      scope: granted,
      turns: 0,
      spent: 0,
      mark,
      untrusted: parent?.untrusted === true || briefTrusted !== true,
      started,
      conversation: parent || conversation === undefined ? undefined : (conversation ?? id),
      state: "running",
      owner,
      handle: undefined,
      output: undefined,
      wasRefused: false,
      modelCalls: new Set(),
      onOver,
    });
  }

  restore(record: RunRecord): void {
    const { parentId, scope, turns, spent, mark, untrusted, started, conversation, ...rest } =
      record;
    const valid =
      Number.isSafeInteger(turns) &&
      turns >= 0 &&
      Number.isFinite(spent) &&
      spent >= 0 &&
      CLASSES.includes(mark) &&
      typeof untrusted === "boolean";
    if (!valid) throw new DispatchError("dispatch.invalid_request", "not the record of a run");
    this.#insert({
      ...rest,
      parent: parentId === undefined ? undefined : this.get(parentId),
      scope: parseScope(scope),
      turns,
      spent,
      mark,
      untrusted,
      started,
      conversation,
      state: "paused",
      owner: undefined,
      handle: undefined,
      output: undefined,
      wasRefused: false,
      modelCalls: new Set(),
      // The call that waited for it is gone with the old hostd.
      onOver: undefined,
    });
  }

  /** Counts a model request that is about to go out. Undefined when the run may not make it. See `CallingRun`. */
  begin(run: Run, isPaid: boolean): ((usd: number) => void) | undefined {
    const isUsedUp = ({ spent, scope }: Run) =>
      isPaid ? spent >= scope.maxBudget : spent > scope.maxBudget;
    if (run.turns >= run.scope.maxTurns || [...lineage(run)].some(isUsedUp)) return undefined;
    if (!isRunning(run)) return undefined;
    this.spend(run, 1, 0);
    // It ends when the turn cannot be stored.
    return isRunning(run) ? (usd) => this.spend(run, 0, usd) : undefined;
  }

  /**
   * An amount that makes no sense uses everything up (C-12). The largest numbers survive JSON; Infinity does not. The
   * ancestors of a run that has ended still pay for it (C-11).
   */
  spend(run: Run, turns: number, cost: number): void {
    const live = [...lineage(run)].find((r) => r.state !== "ended");
    const wasOverspent = live !== undefined && isOverspent(live);
    const isCount = Number.isSafeInteger(turns) && turns >= 0;
    run.turns = isCount
      ? Math.min(run.turns + turns, Number.MAX_SAFE_INTEGER)
      : Number.MAX_SAFE_INTEGER;
    const amount = Number.isFinite(cost) && cost >= 0 ? cost : Number.MAX_VALUE;
    for (const r of lineage(run)) r.spent = Math.min(r.spent + amount, Number.MAX_VALUE);
    // Each change is stored while a run is paused. One that goes on after its limit would fill the store without end.
    if (!live) return;
    if (wasOverspent && pausedIn(live)) this.end(live, { by: "host" });
    else this.changed(live);
  }

  /** What the run used or saw has changed. What is stored of a paused run must never fall behind (C-11, C-19). */
  changed(run: Run): void {
    const paused = pausedIn(run);
    if (!paused || run.state === "ended") return;
    try {
      this.#options.onCount(run.id);
    } catch (error) {
      this.#options.onFault?.(error);
      this.end(paused, { by: "host" });
    }
  }

  /**
   * A child is up. Until the function that comes back is called, its runs get the marks of those beside it, and are
   * stored with them where they are paused.
   */
  enter(owner: object): () => void {
    const onRise = () => {
      const runs = this.ownedBy(owner);
      // All of them have it before anything is stored, because a parent is stored with its subagent.
      for (const run of runs) this.#take(run);
      for (const run of runs) this.changed(run);
    };
    return this.#options.beside?.enter(undefined, onRise) ?? (() => {});
  }

  /** What the run has seen counts for the runs beside it, and the other way round. Before its child gets the data. */
  share(run: Run): void {
    this.#options.beside?.rise(run);
    this.#take(run);
  }

  #take(run: Run): void {
    const marks = this.#options.beside?.marks;
    if (!marks) return;
    raise(run, marks.mark);
    run.untrusted ||= marks.untrusted;
  }

  /** From now on no call of the run or its subagents is allowed. */
  cancel(run: Run): void {
    for (const r of this.#withChildren(run)) halt(r, "cancelled");
  }

  /**
   * The run and its subagents are over. All of them are dead before anyone hears of it. What a subagent has seen counts
   * for its parent from here on, also when no call waits for its result, as after a restart (C-04, C-19).
   */
  end(run: Run, end: RunEnd): void {
    if (run.state === "ended") return;
    const over = this.#withChildren(run);
    for (const r of over) {
      r.state = "ended";
      this.#runs.delete(r.id);
    }
    // Subagents come after their parents. The parents have to have it before anything is stored.
    for (const { parent, mark } of over.toReversed()) {
      if (!parent) continue;
      raise(parent, mark);
      parent.untrusted = true;
    }
    if (run.parent?.owner) this.share(run.parent);
    // Before the records are made, so that they hold what the open calls cost.
    for (const r of over) stopCalls(r);
    let isStored = true;
    for (const r of over) {
      const record = recordOf(r);
      let told: RunEnd = r === run ? end : { by: "host" };
      try {
        this.#options.onEnd(record, told);
      } catch (error) {
        // The others are over too, and have to be reported. A summary that nobody stored goes nowhere.
        told = { by: "host" };
        isStored = false;
        this.#options.onFault?.(error);
      }
      r.onOver?.({ run: record, end: told });
      // A connection remembers its handles for good, and with them the run. It need not keep the summary.
      r.onOver = undefined;
    }
    // Else the event of its end has the marks of its parent too.
    if (!isStored && run.parent) this.changed(run.parent);
  }

  #insert(given: Run): Run {
    if (this.#runs.has(given.id)) {
      throw new DispatchError("dispatch.invalid_request", "the run exists already");
    }
    // What must stay on this node stays here in a subagent too (C-04).
    const run: Run = given.parent?.tier === "local" ? { ...given, tier: "local" } : given;
    this.#runs.set(run.id, run);
    return run;
  }

  #withChildren(run: Run): Run[] {
    return [...this.#runs.values()].filter((r) => [...lineage(r)].includes(run));
  }

  #left({ scope, turns, spent }: Run): RunScope {
    return {
      ...scope,
      maxTurns: Math.max(0, scope.maxTurns - turns),
      maxBudget: Math.max(0, scope.maxBudget - spent),
    };
  }
}
