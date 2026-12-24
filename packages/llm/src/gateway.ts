import type { ModelRouting } from "@hn/spec-schema";
import type { Model, ModelRequest, protocol } from "@openai/agents-core";
import { OpenAIChatCompletionsModel } from "@openai/agents-openai";
import OpenAI from "openai";
import { LlmError } from "./errors";
import { JobModel, silenceSdk } from "./job-model";
import type { LlmProvider } from "./provider";
import { type JobContext, targetsFor } from "./routing";
import { JOB_HEADER, LLM_BASE_URL, RUN_HEADER, socketFetch, TIER_HEADER } from "./transport/index";

export interface GatewayOptions {
  /** This child's own host socket (C-09). */
  socketPath: string;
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

/** Calls models through the host `/llm` route over the host socket. It knows no other address (C-03). */
export class GatewayProvider implements LlmProvider {
  readonly #routing: ModelRouting;
  readonly #fetch: ReturnType<typeof socketFetch>;

  constructor({ socketPath, routing }: GatewayOptions) {
    silenceSdk();
    if (routing.status !== "active")
      throw new LlmError("llm.draft_routing", "a draft routing is for replay tests only");
    this.#routing = routing;
    this.#fetch = socketFetch(socketPath);
  }

  model(job: string, context: JobContext): Model {
    return new JobModel(targetsFor(this.#routing, job, context), ({ tier, modelId }) => {
      const client = new OpenAI({
        apiKey: "none", // The client insists on one. The transport drops it, and the host adds the real key.
        baseURL: LLM_BASE_URL,
        defaultHeaders: { [JOB_HEADER]: job, [TIER_HEADER]: tier, [RUN_HEADER]: context.run },
        fetch: this.#fetch,
        logLevel: "off",
        maxRetries: 0,
      });
      return new CompleteStreamModel(client, modelId, { strictFeatureValidation: true });
    });
  }
}
