import { LlmError } from "@hn/llm";
import { Agent, type Model, Runner } from "@openai/agents-core";
import { codeOf } from "./errors";
import { type PausedRun, pack, restore, unpack } from "./state";
import { HostTools } from "./tools";
import type { LoopEnd, LoopOptions, RunParams, StartParams } from "./types";

/** The limit of a summary in the specs, in characters. */
const MAX_SUMMARY = 8192;

const failed = (error_code: string): LoopEnd => ({
  type: "finished",
  outcome: "failed",
  error_code,
});

/** Until there is a session store (WS04-P4), the summary is the whole answer. */
function completed(text: string): LoopEnd {
  const fits = text.length <= MAX_SUMMARY;
  // Not half of a character at the cut.
  const summary = fits
    ? text
    : `${text.slice(0, MAX_SUMMARY - 1).replace(/[\ud800-\udbff]$/, "")}…`;
  return { type: "finished", outcome: "completed", ...(summary && { summary }) };
}

/** The run's model. The host hears of every answer: it counts turns and money by it. */
function modelOf(
  { handle, tier }: RunParams,
  { host, llm, profile, signal }: LoopOptions,
  tools: HostTools,
): Model {
  const model = llm.model(profile.job, {
    run: handle,
    ...(tier !== "inherit" && { parent: tier }),
    // A run on the local tier must not reach a cloud one through its job's routing (C-04).
    offline: tier === "local",
  });
  return {
    async getResponse(request) {
      const response = await model.getResponse(request);
      const { inputTokens, outputTokens } = response.usage;
      const isCount = (n: number) => Number.isSafeInteger(n) && n >= 0;
      if (!isCount(inputTokens) || !isCount(outputTokens)) {
        throw new LlmError("llm.bad_response", "the usage is not a count");
      }
      signal.throwIfAborted();
      host.notify("run.usage", {
        handle,
        input_tokens: inputTokens,
        output_tokens: outputTokens,
      });
      return { ...response, output: tools.prepare(request, response.output) };
    },
    getStreamedResponse() {
      throw new Error("the loop does not stream");
    },
  };
}

async function attempt(run: RunParams, options: LoopOptions): Promise<LoopEnd> {
  let tools: HostTools | undefined;
  try {
    const { profile, signal } = options;
    const paused: PausedRun | undefined = "state" in run ? unpack(run) : undefined;
    const isApproved = "decision" in run && run.decision === "approved";
    tools = new HostTools(run, options, isApproved ? paused : undefined);
    const agent = new Agent({
      name: run.agent,
      instructions: profile.instructions,
      model: modelOf(run, options, tools),
      tools: tools.tools,
    });
    const runner = new Runner({
      tracingDisabled: true,
      // One after another: after an `interrupted` result no other call may go out.
      toolExecution: { maxFunctionToolConcurrency: 1 },
    });
    const input =
      paused && "decision" in run
        ? await restore(agent, paused, run.decision)
        : (run as StartParams).brief;
    const { state, finalOutput } = await runner.run(agent, input, {
      signal,
      maxTurns: profile.maxTurns,
    });
    if (tools.waiting) return { type: "paused", state: pack(run.run_id, tools.waiting, state) };
    return completed(finalOutput ?? "");
  } catch (error) {
    return tools?.gone ? { type: "gone" } : failed(codeOf(error));
  }
}

/** Runs an agent until it finishes, pauses or is stopped. Never rejects. */
export function runLoop(run: RunParams, options: LoopOptions): Promise<LoopEnd> {
  const { signal } = options;
  return new Promise((resolve) => {
    // Not left to the SDK, which can wait for a call that never returns.
    const stop = () =>
      resolve(signal.reason === "expired" ? { type: "gone" } : failed("CANCELLED"));
    if (signal.aborted) return stop();
    signal.addEventListener("abort", stop, { once: true });
    attempt(run, options).then((end) => {
      signal.removeEventListener("abort", stop);
      resolve(end);
    });
  });
}
