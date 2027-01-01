/**
 * hostd module `harness/solver`: hostd's side of the tool `solve`. It builds the `solve-request`, has engined answer it
 * and checks the answer. It writes nothing: a plan reaches the calendar only through `propose`. Owning workstream: WS02.
 * Constraints: C-04, C-08, C-19, C-26. Architecture: docs/architecture/04-tools-permissions-hooks.md, ADR-0021.
 */
import type { DataClass, SolveResult, SolveToolArgs } from "@hn/spec-schema";
import { validate } from "@hn/validate";
import { type Beside, childrenUp, LaunchError } from "../../launcher/index";
import { Records, type Store } from "../../store/index";
import { isConflict, isPlan } from "./plan";
import { type Built, buildRequest, type Problem, type Source } from "./request";

export type { Problem } from "./request";

export interface SolverOptions {
  /** With `entityProjector` among the projectors of its log. */
  store: Store;
  /** Runs one engined in its jail, with limits on time and bytes, and gives what it wrote. */
  run: (request: string, signal: AbortSignal) => Promise<string>;
  /** Hears why there was no answer. What it gets holds nothing of a record (C-26). */
  onFault?: (error: unknown) => void;
  /** As in `DispatchOptions`: what engined gets counts for the runs beside it. */
  beside?: Beside | undefined;
}

/** `limit`: engined stopped before it knew whether there is a plan. */
export type Failure = "timeout" | "unavailable" | "tool_error" | "limit";
type Result = { answer: object } | { problem: Problem } | { failure: Failure };
export type Outcome = Result & Source;

export class SolverError extends Error {
  override readonly name = "SolverError";
  readonly code = "solver.wrong_answer";
  constructor() {
    super("solver.wrong_answer: the answer of engined does not fit its request");
  }
}

/** Calls that wait for the one engined. */
const MAX_WAITING = 4;

export class Solver {
  readonly #options: SolverOptions;
  readonly #records: Records;
  readonly #stop = new AbortController();
  #last: Promise<unknown> = Promise.resolve();
  #open = 0;

  constructor(options: SolverOptions) {
    this.#options = { beside: childrenUp, ...options };
    this.#records = new Records(options.store);
  }

  /** The arguments must have passed the spec. `limit` is the most private class that the caller may see. */
  async solve(args: SolveToolArgs, { limit }: { limit: DataClass }): Promise<Outcome> {
    const built = buildRequest(args, this.#records, limit);
    const { dataClass, isTrusted } = built;
    const result = "problem" in built ? { problem: built.problem } : await this.#ask(built, args);
    return { ...result, dataClass, isTrusted };
  }

  /** Stops engined, and resolves when it is gone. Every later call is `unavailable`. */
  async close(): Promise<void> {
    this.#stop.abort();
    await this.#last;
  }

  async #ask(built: Built & Source, args: SolveToolArgs): Promise<Result> {
    const { onFault = () => {} } = this.#options;
    let text: string;
    try {
      const run = this.#inTurn(built);
      if (!run) return { failure: "unavailable" };
      text = await run;
    } catch (error) {
      onFault(error);
      return { failure: isLaunchError(error, "launcher.call_timeout") ? "timeout" : "unavailable" };
    }
    const result = read(text);
    if (result?.status === "refused" && result.code === "limit") return { failure: "limit" };
    if (result?.status === "solved" && isPlan(built.request, result)) {
      return { answer: planOf(result, built, args) };
    }
    if (result?.status === "infeasible" && isConflict(built.request, result.conflict)) {
      const conflict = result.conflict.map((id) => built.names.get(id));
      return { answer: { status: "no_plan", conflict } };
    }
    onFault(new SolverError());
    return { failure: "tool_error" };
  }

  /** One engined at a time: each may take a gigabyte. Undefined when too many calls wait, or hostd stops. */
  #inTurn({ request, dataClass, isTrusted }: Built & Source): Promise<string> | undefined {
    const { signal } = this.#stop;
    const { beside, run: runEngine } = this.#options;
    if (signal.aborted || this.#open > MAX_WAITING) return undefined;
    this.#open++;
    const run = this.#last
      .then(async () => {
        signal.throwIfAborted();
        // Before engined starts, because its answer is too late: another child can have the request by then (C-04).
        const over = beside?.expect({ mark: dataClass, untrusted: !isTrusted });
        try {
          return await runEngine(JSON.stringify(request), signal);
        } finally {
          over?.();
        }
      })
      .catch((error: unknown) => {
        // It may still run, so no other one starts until hostd does.
        if (isLaunchError(error, "launcher.kill_failed")) this.#stop.abort();
        throw error;
      })
      .finally(() => {
        this.#open--;
      });
    this.#last = run.catch(() => {});
    return run;
  }
}

const isLaunchError = (error: unknown, code: LaunchError["code"]) =>
  error instanceof LaunchError && error.code === code;

/** Undefined when it is not a result. */
function read(text: string): SolveResult | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  const parsed = validate("solve-result", value);
  return parsed.ok ? (parsed.value as SolveResult) : undefined;
}

/** The plan with the ids of the records, and with dates in the offset that the caller used. */
function planOf(
  { optimal, placed, unplaced }: Extract<SolveResult, { status: "solved" }>,
  { request, names, zero }: Built,
  { start }: SolveToolArgs,
) {
  const lengths = new Map(request.tasks.map(({ id, minutes }) => [id, minutes]));
  const offset = /(?:Z|[+-]\d\d:?\d\d)$/i.exec(start)?.[0] ?? "Z";
  const timeAt = (minute: number) => timestamp(zero + minute * 60_000, offset);
  return {
    status: "plan",
    optimal,
    placed: placed.map(({ id, start: at, reasons }) => ({
      ...names.get(id),
      start: timeAt(at),
      end: timeAt(at + (lengths.get(id) as number)),
      reasons: reasons.map((reason) =>
        reason.code === "window" ? reason : { code: reason.code, ...names.get(reason.id) },
      ),
    })),
    unplaced: unplaced.map(({ id }) => (names.get(id) as { id: string }).id),
  };
}

function timestamp(ms: number, offset: string): string {
  const [, sign, hours, minutes] = /([+-])(\d\d):?(\d\d)/.exec(offset) ?? [];
  const ahead = (Number(hours ?? 0) * 60 + Number(minutes ?? 0)) * (sign === "-" ? -1 : 1);
  return new Date(ms + ahead * 60_000).toISOString().slice(0, 19) + offset;
}
