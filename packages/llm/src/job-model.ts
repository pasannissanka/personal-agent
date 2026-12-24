import {
  getOrCreateTrace,
  type Model,
  type ModelRequest,
  type ModelResponse,
  protocol,
  setSensitiveDataLoggingEnabled,
  setTraceProcessors,
  setTracingDisabled,
} from "@openai/agents-core";
import { APIConnectionError, APIError, APIUserAbortError } from "openai";
import { LlmError } from "./errors";
import type { Target } from "./routing";

type StreamEvent = protocol.StreamEvent;

/** Importing the SDK registers a trace exporter. Every provider calls this first (C-20, C-26). */
export function silenceSdk(): void {
  setTracingDisabled(true);
  setTraceProcessors([]);
  setSensitiveDataLoggingEnabled(false);
}

/** Drops the original error: its text and body may repeat the prompt or the provider's reply (C-26). */
function toLlmError(error: unknown, signal: AbortSignal | undefined): LlmError {
  if (error instanceof LlmError) return error;
  if (signal?.aborted || error instanceof APIUserAbortError)
    return new LlmError("llm.aborted", "the caller stopped the call");
  if (error instanceof APIConnectionError)
    return new LlmError("llm.unavailable", "no connection to the gateway");
  if (error instanceof APIError && typeof error.status === "number") {
    const { status } = error;
    const busy = status === 408 || status === 429 || status >= 500;
    return new LlmError(busy ? "llm.unavailable" : "llm.refused", `the gateway gave ${status}`);
  }
  return new LlmError("llm.bad_response", "the reply is not a valid model response");
}

/** Provider data would be merged over the request body, the routed model included. */
function plain(request: ModelRequest): ModelRequest {
  const { providerData: _data, ...modelSettings } = request.modelSettings;
  return { ...request, modelSettings, tracing: false };
}

function checkOutput(output: unknown): void {
  if (!protocol.OutputModelItem.array().nonempty().safeParse(output).success)
    throw new LlmError("llm.bad_response", "the reply is not a valid model response");
}

/** One job's targets behind one SDK model. See `LlmProvider.model` for when it moves to the next target. */
export class JobModel implements Model {
  readonly #targets: readonly Target[];
  readonly #open: (target: Target) => Model;

  constructor(targets: readonly Target[], open: (target: Target) => Model) {
    this.#targets = targets;
    this.#open = open;
  }

  async getResponse(request: ModelRequest): Promise<ModelResponse> {
    for (const target of this.#targets) {
      try {
        // Outside a run the SDK model fails without a trace context, even with tracing off.
        const response = await getOrCreateTrace(() =>
          this.#open(target).getResponse(plain(request)),
        );
        checkOutput(response.output);
        return response;
      } catch (error) {
        const known = toLlmError(error, request.signal);
        if (known.code !== "llm.unavailable") throw known;
      }
    }
    throw new LlmError("llm.queued", "no target of the job can take the call now");
  }

  async *getStreamedResponse(request: ModelRequest): AsyncIterable<StreamEvent> {
    for (const target of this.#targets) {
      let started = false;
      try {
        const events = this.#open(target).getStreamedResponse(plain(request));
        for await (const event of events) {
          if (event.type === "response_done") checkOutput(event.response.output);
          started = true;
          yield event;
        }
        return;
      } catch (error) {
        const known = toLlmError(error, request.signal);
        if (started || known.code !== "llm.unavailable") throw known;
      }
    }
    throw new LlmError("llm.queued", "no target of the job can take the call now");
  }
}
