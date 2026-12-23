import type { ModelRouting } from "@hn/spec-schema";
import { type Model, type ModelRequest, Usage } from "@openai/agents-core";
import { type Cassette, canonical, hashesOf, parseCassette, recordedRequest } from "./cassette";
import { LlmError } from "./errors";
import { JobModel, silenceSdk } from "./job-model";
import type { LlmProvider } from "./provider";
import { type JobContext, type Target, targetsFor } from "./routing";

export interface ReplayOptions {
  /** May be a draft. */
  routing: ModelRouting;
  /** Parsed cassette files. Extra fields are allowed; a bad shape or a key that does not match is refused. */
  cassettes: readonly unknown[];
}

/** Replays recorded responses with no network. A miss is final: every later call and `finish()` throw it again. */
export class ReplayProvider implements LlmProvider {
  readonly #routing: ModelRouting;
  readonly #cassettes = new Map<string, Cassette>();
  #miss: LlmError | undefined;

  constructor({ routing, cassettes }: ReplayOptions) {
    silenceSdk();
    this.#routing = routing;
    for (const value of cassettes) {
      const cassette = parseCassette(value);
      const same = this.#cassettes.get(cassette.key);
      if (same && canonical(same.response) !== canonical(cassette.response))
        throw new LlmError("llm.cassette_invalid", `two responses for key ${cassette.key}`);
      this.#cassettes.set(cassette.key, cassette);
    }
  }

  model(job: string, context: JobContext): Model {
    return new JobModel(targetsFor(this.#routing, job, context), (target) => {
      const replay = (request: ModelRequest) => this.#replay(target, request);
      return {
        async getResponse(request) {
          const { output, usage } = replay(request);
          return { output, usage: new Usage({ requests: 1, ...usage }) };
        },
        async *getStreamedResponse(request) {
          const { output, usage } = replay(request);
          yield { type: "response_started" };
          yield { type: "response_done", response: { id: "replay", output, usage } };
        },
      };
    });
  }

  /** Call at the end of a test: throws the first miss, even if the code under test swallowed it. */
  finish(): void {
    if (this.#miss) throw this.#miss;
  }

  #replay({ job, modelId }: Target, request: ModelRequest) {
    this.finish();
    const recorded = recordedRequest(request);
    const hashes = hashesOf(recorded, modelId);
    const cassette = this.#cassettes.get(hashes.key);
    if (!cassette) {
      const all = [...this.#cassettes.values()];
      const messages = canonical(recorded.messages);
      const parts = {
        prompt: all.some((c) => c.promptHash === hashes.promptHash),
        tools: all.some((c) => c.toolSchemaHash === hashes.toolSchemaHash),
        model: all.some((c) => c.modelId === modelId),
        messages: all.some((c) => canonical(c.request.messages) === messages),
      };
      const unknown = Object.entries(parts).flatMap(([part, known]) => (known ? [] : [part]));
      this.#miss = new LlmError(
        "llm.cassette_miss",
        `job ${job}, not in any cassette: ${unknown.join(", ") || "this combination"}. ` +
          "If the prompt surface changed, a maintainer runs `pnpm eval:record`",
      );
      throw this.#miss;
    }
    const { output, usage } = structuredClone(cassette.response);
    return { output, usage: { ...usage, totalTokens: usage.inputTokens + usage.outputTokens } };
  }
}
