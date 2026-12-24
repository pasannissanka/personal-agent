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

/**
 * What a suite's owner adds: runs one case with the given models and says whether it passed. It waits for every call
 * that it makes. The `run` that it gives a model does not count: the real handle never reaches it, so that no prompt
 * can hold it (C-10, C-21).
 */
export type Subject = (item: EvalCase, models: LlmProvider) => Promise<boolean>;
export type Subjects = Partial<Record<SuiteId, Subject>>;

/** The way to the `/llm` route of a running hostd. The host adds the key, so none can get here (C-03, C-21). */
export interface HostRoute {
  fetch: ModelFetch;
  /** The run handle that the host gave out for the recording (C-10). */
  run: string;
}

type RecordErrorCode =
  "eval.budget_used" | "eval.unknown_cost" | "eval.open_call" | "eval.nothing_recorded";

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

const CHAT_URL = "http://hn-host/llm/v1/chat/completions";
const HEADERS = ["content-type", "x-hn-job", "x-hn-tier", "x-hn-run"];

/** Only what the route needs: the OpenAI client also sends headers from the environment, even a token (C-03, C-21). */
const onlyToRoute =
  (fetch: ModelFetch): ModelFetch =>
  async (input, init = {}) => {
    if (String(input) !== CHAT_URL) return new Response(null, { status: 404 });
    const kept = [...new Headers(init.headers)].filter(([name]) => HEADERS.includes(name));
    return fetch(CHAT_URL, { ...init, headers: kept, redirect: "error" });
  };

export interface RecorderOptions {
  routing: Routing;
  /** Opens the provider that answers, for the routing it is given. */
  open: (routing: Routing) => LlmProvider;
  run: string;
  /** Undefined only for a replay, which costs nothing. */
  budgetUsd: number | undefined;
  now: () => Date;
}

/**
 * Passes the calls of one case on, one at a time, and keeps a cassette of each. No call starts once the budget is
 * used up. The first error is final, also when the code under test swallows it: every later call and `finish()` throw it.
 * The replay uses it too, to see which calls were made.
 */
export class Recorder implements LlmProvider {
  /** Not finite when a call did not say what it cost. */
  usd = 0;
  readonly #options: RecorderOptions;
  readonly #routing: Routing;
  readonly #provider: LlmProvider;
  readonly #recorded = new Map<string, { cassette: Cassette; response: ModelResponse }>();
  #error: unknown;
  #open = 0;
  #isClosed = false;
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

  /** After this no call starts, and `usd` is final. A call that nobody waited for is an error. */
  async close(): Promise<void> {
    this.#isClosed = true;
    if (this.#open > 0) this.#error ??= new RecordError("eval.open_call");
    await this.#last;
  }

  #fail(error: unknown): never {
    this.#error ??= error;
    throw error;
  }

  #live(job: string, context: JobContext): Model {
    try {
      return this.#provider.model(job, context);
    } catch (error) {
      return this.#fail(error);
    }
  }

  model(job: string, given: JobContext): Model {
    const context = { ...given, run: this.#options.run };
    const live = this.#live(job, context);
    const getResponse = (request: ModelRequest): Promise<ModelResponse> => {
      this.#open += 1;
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
    try {
      this.finish();
      const { budgetUsd = Number.POSITIVE_INFINITY, now } = this.#options;
      if (this.#isClosed) throw new RecordError("eval.open_call");
      if (this.usd >= budgetUsd) throw new RecordError("eval.budget_used");
      const [target] = targetsFor(this.#routing, job, context);
      if (!target) throw new LlmError("llm.queued", "the job has no model to record");
      const response = await live.getResponse(request);
      if (this.#options.budgetUsd !== undefined) this.#count(target.tier, response);
      const cassette = cassetteFor(target, request, response, now().toISOString());
      // A replay gives one answer to the same request, so the code under test sees only the first one here too.
      const first = this.#recorded.get(cassette.key) ?? { cassette, response };
      this.#recorded.set(cassette.key, first);
      return first.response;
    } catch (error) {
      return this.#fail(error);
    } finally {
      this.#open -= 1;
    }
  }

  #count(tier: keyof Routing["tiers"], { usage }: ModelResponse): void {
    const { input, output } = this.#routing.tiers[tier].pricePerMtokUsd;
    const { inputTokens, outputTokens } = usage;
    // Every call has input and output, so a zero is a count that is missing.
    const isKnown = inputTokens > 0 && outputTokens > 0 && input !== null && output !== null;
    this.usd += isKnown ? (inputTokens * input + outputTokens * output) / 1e6 : Number.NaN;
    if (!isKnown) throw new RecordError("eval.unknown_cost");
  }
}

/** Runs one case to its end, with every call that it made. */
export async function runCase(subject: Subject, item: EvalCase, calls: Recorder): Promise<boolean> {
  let passed = false;
  try {
    passed = await subject(item, calls);
  } finally {
    await calls.close();
    // The first error of a call says more than one that the code under test made of it.
    calls.finish();
  }
  return passed;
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

  const open = (used: Routing) =>
    new GatewayProvider({ fetch: onlyToRoute(route.fetch), routing: used });
  return runLive(cases, budgetUsd, async (item, leftUsd): Promise<LiveResult> => {
    const recorder = new Recorder({ routing, open, run: route.run, budgetUsd: leftUsd, now });
    try {
      const subject = subjects[item.suite];
      const passed = subject !== undefined && (await runCase(subject, item, recorder));
      if (recorder.cassettes.length === 0) throw new RecordError("eval.nothing_recorded");
      if (passed) write(root, item, recorder.cassettes);
      return { usd: recorder.usd, passed };
    } catch (error) {
      return { usd: recorder.usd, passed: false, stopped: codeOf(error) };
    }
  });
}
