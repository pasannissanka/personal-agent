import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type Cassette,
  cassetteFor,
  GatewayProvider,
  type JobContext,
  LlmError,
  type LlmProvider,
  type ModelFetch,
  type ReplayOptions,
  targetsFor,
} from "@hn/llm";
import type { EvalCase, SuiteId } from "./index";
import { type LiveResult, runLive } from "./live";
import type { Report } from "./replay";
import type { Suite } from "./suites";

export type Routing = ReplayOptions["routing"];
type Model = ReturnType<LlmProvider["model"]>;
type ModelRequest = Parameters<Model["getResponse"]>[0];
type ModelResponse = Awaited<ReturnType<Model["getResponse"]>>;
type StreamEvent =
  ReturnType<Model["getStreamedResponse"]> extends AsyncIterable<infer Event> ? Event : never;
type DoneEvent = Extract<StreamEvent, { type: "response_done" }>;

/** What a suite's owner adds: runs one case with the given models and says whether it passed. */
export type Subject = (
  item: EvalCase,
  models: LlmProvider,
  run: JobContext["run"],
) => Promise<boolean>;
export type Subjects = Partial<Record<SuiteId, Subject>>;

/** The way to the `/llm` route of a running hostd. The host adds the key, so none can get here (C-03, C-21). */
export interface HostRoute {
  fetch: ModelFetch;
  /** The run handle that the host gave out for the recording (C-10). */
  run: string;
}

type RecordErrorCode =
  "eval.budget_used" | "eval.unknown_cost" | "eval.bad_case_id" | "eval.nothing_recorded";

class RecordError extends Error {
  override readonly name = "RecordError";
  readonly code: RecordErrorCode;

  constructor(code: RecordErrorCode) {
    super(code);
    this.code = code;
  }
}

/** Only the code: a message could hold a response (C-21, C-26). */
export const codeOf = (error: unknown): string =>
  error instanceof LlmError || error instanceof RecordError ? error.code : "eval.error";

/** With a fallback nobody could tell which model gave the recorded answer. */
function withoutFallback(routing: Routing): Routing {
  const jobs = Object.entries(routing.jobs).map(([name, job]) => [
    name,
    { ...job, fallback: ["queue"] },
  ]);
  return { ...routing, jobs: Object.fromEntries(jobs) as Routing["jobs"] };
}

export interface RecorderOptions {
  routing: Routing;
  /** Opens the live provider for the routing it is given. */
  open: (routing: Routing) => LlmProvider;
  budgetUsd: number;
  now: () => Date;
}

/**
 * Passes the calls of one case on, one at a time, and keeps a cassette of each. No call starts once the budget is
 * used up. The first error is final, also when the code under test swallows it: every later call and `finish()` throw it.
 */
export class Recorder implements LlmProvider {
  /** Not finite when a call did not say what it cost. */
  usd = 0;
  readonly #options: RecorderOptions;
  readonly #routing: Routing;
  readonly #provider: LlmProvider;
  readonly #recorded = new Map<string, { cassette: Cassette; response: ModelResponse }>();
  #error: unknown;
  #last: Promise<unknown> = Promise.resolve();

  constructor(options: RecorderOptions) {
    this.#options = options;
    this.#routing = withoutFallback(options.routing);
    this.#provider = options.open(this.#routing);
  }

  get cassettes(): Cassette[] {
    return [...this.#recorded.values()].map(({ cassette }) => cassette);
  }

  finish(): void {
    if (this.#error !== undefined) throw this.#error;
  }

  model(job: string, context: JobContext): Model {
    const live = this.#provider.model(job, context);
    const getResponse = (request: ModelRequest): Promise<ModelResponse> => {
      const next = this.#last.then(() => this.#call(live, job, context, request));
      this.#last = next.catch(() => {});
      return next;
    };
    return {
      getResponse,
      // Not streamed, like the replay: a cassette holds whole answers.
      async *getStreamedResponse(request): ReturnType<Model["getStreamedResponse"]> {
        const { output, usage } = await getResponse(request);
        const { inputTokens, outputTokens, totalTokens } = usage;
        // `@hn/llm` has checked that the output is made of these items.
        const items = output as DoneEvent["response"]["output"];
        yield { type: "response_started" };
        yield {
          type: "response_done",
          response: {
            id: "record",
            output: items,
            usage: { inputTokens, outputTokens, totalTokens },
          },
        };
      },
    };
  }

  async #call(
    live: Model,
    job: string,
    context: JobContext,
    request: ModelRequest,
  ): Promise<ModelResponse> {
    this.finish();
    try {
      if (this.usd >= this.#options.budgetUsd) throw new RecordError("eval.budget_used");
      const [target] = targetsFor(this.#routing, job, context);
      if (!target) throw new LlmError("llm.queued", "the job has no model to record");
      const response = await live.getResponse(request);
      const { input, output } = this.#routing.tiers[target.tier].pricePerMtokUsd;
      const { inputTokens, outputTokens } = response.usage;
      // Every request has input, so without a count nobody knows what the call cost.
      const isKnown = inputTokens > 0 && outputTokens >= 0 && input !== null && output !== null;
      this.usd += isKnown ? (inputTokens * input + outputTokens * output) / 1e6 : Number.NaN;
      if (!isKnown) throw new RecordError("eval.unknown_cost");
      const at = this.#options.now().toISOString();
      const cassette = cassetteFor(target, request, response, at);
      // A replay gives one answer to the same request, so the code under test sees only the first one here too.
      const first = this.#recorded.get(cassette.key) ?? { cassette, response };
      this.#recorded.set(cassette.key, first);
      return first.response;
    } catch (error) {
      this.#error ??= error;
      throw error;
    }
  }
}

/** One file per case, so that a new recording leaves none of the old calls behind. */
function write(root: string, { suite, id: caseId }: EvalCase, cassettes: Cassette[]): void {
  const folder = join(root, "cassettes", suite);
  mkdirSync(folder, { recursive: true });
  const calls = cassettes.map((cassette) => ({ suite, caseId, ...cassette }));
  writeFileSync(join(folder, `${caseId}.json`), `${JSON.stringify(calls, null, 2)}\n`);
}

export interface RecordOptions {
  /** The `evals` folder. */
  root: string;
  suites: Suite[];
  subjects: Subjects;
  routing: Routing;
  route: HostRoute | undefined;
  budgetUsd: number;
  now: () => Date;
}

/** Records every case that has a subject. A case that fails or stops keeps its old cassettes. */
export async function record(options: RecordOptions): Promise<Report> {
  const { root, suites, subjects, routing, route, budgetUsd, now } = options;
  const cases = suites.flatMap((suite) => (subjects[suite.id] ? suite.cases : []));
  const missing: string[] = [];
  if (routing.status !== "active") missing.push("the model routing is a draft");
  if (cases.length === 0) missing.push("no suite has code that runs its cases");
  if (!route) missing.push("hostd has no way in for evals");
  if (!route || missing.length > 0)
    return { status: "incomplete", lines: missing.map((what) => `nothing was called: ${what}`) };

  const open = (used: Routing) => new GatewayProvider({ fetch: route.fetch, routing: used });
  return runLive(cases, budgetUsd, async (item, leftUsd): Promise<LiveResult> => {
    const recorder = new Recorder({ routing, open, budgetUsd: leftUsd, now });
    try {
      if (!/^[\w-]+$/.test(item.id)) throw new RecordError("eval.bad_case_id");
      const passed = (await subjects[item.suite]?.(item, recorder, route.run)) === true;
      recorder.finish();
      if (recorder.cassettes.length === 0) throw new RecordError("eval.nothing_recorded");
      if (passed) write(root, item, recorder.cassettes);
      return { usd: recorder.usd, passed };
    } catch (error) {
      return { usd: recorder.usd, passed: false, stopped: codeOf(error) };
    }
  });
}
