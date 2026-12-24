import type { ModelRouting } from "@hn/spec-schema";
import type { Model, ModelRequest, protocol } from "@openai/agents-core";
import { OpenAIChatCompletionsModel } from "@openai/agents-openai";
import OpenAI from "openai";
import { LlmError } from "./errors";
import { JobModel, silenceSdk } from "./job-model";
import type { LlmProvider } from "./provider";
import { type JobContext, targetsFor } from "./routing";

/** The only base URL. `hn-host` is not a real host: agentd takes the call to its socket (ADR-0042). */
const LLM_BASE_URL = "http://hn-host/llm/v1";

/** The part of `fetch` that a provider needs. */
export type ModelFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface GatewayOptions {
  /** The way to the host over this child's own socket, from agentd (C-09). */
  fetch: ModelFetch;
  /** The host's read-only view, already validated. A draft is refused. */
  routing: ModelRouting;
}

/** The SDK takes a stream that just ends for a whole answer, unless the vendor's own URL is used. */
class CompleteStreamModel extends OpenAIChatCompletionsModel {
  override async *getStreamedResponse(request: ModelRequest): AsyncIterable<protocol.StreamEvent> {
    let finished = false;
    for await (const event of super.getStreamedResponse(request)) {
      if (event.type === "model" && event.event?.choices?.[0]?.finish_reason) finished = true;
      if (event.type === "response_done" && !finished)
        throw new LlmError("llm.unavailable", "the stream ended early");
      yield event;
    }
  }
}

/** Calls models through the host `/llm` route with the `fetch` it is given. It knows no other address (C-03). */
export class GatewayProvider implements LlmProvider {
  readonly #routing: ModelRouting;
  readonly #fetch: ModelFetch;

  constructor({ fetch, routing }: GatewayOptions) {
    silenceSdk();
    if (routing.status !== "active")
      throw new LlmError("llm.draft_routing", "a draft routing is for replay tests only");
    this.#routing = routing;
    this.#fetch = fetch;
  }

  model(job: string, context: JobContext): Model {
    return new JobModel(targetsFor(this.#routing, job, context), ({ tier, modelId }) => {
      const client = new OpenAI({
        apiKey: "none", // The client insists on one. agentd drops it, and the host adds the real key.
        baseURL: LLM_BASE_URL,
        defaultHeaders: { "x-hn-job": job, "x-hn-tier": tier, "x-hn-run": context.run },
        fetch: this.#fetch,
        logLevel: "off",
        maxRetries: 0,
      });
      return new CompleteStreamModel(client, modelId, { strictFeatureValidation: true });
    });
  }
}
