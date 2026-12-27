import { LlmError } from "@hn/llm";
import { Agent, type AgentInputItem, type Model, Runner, user } from "@openai/agents-core";
import { fenceUntrusted } from "../context/fence";
import { refusedText, systemTextOf } from "../context/layers";
import { codeOf } from "./errors";
import { type PausedRun, pack, restore, unpack } from "./state";
import { HostTools, jsonObject } from "./tools";
import type { LoopEnd, LoopOptions, ResumeParams, RunParams, StartParams } from "./types";

/** The limit of a summary in the specs, in characters. */
const MAX_SUMMARY = 8192;

const failed = (error_code: string): LoopEnd => ({
  type: "finished",
  outcome: "failed",
  error_code,
});

/** Until there is a session store (WS04-P4), the summary is the whole answer. */
function completed(text: string) {
  const fits = text.length <= MAX_SUMMARY;
  // Not half of a character at the cut.
  const summary = fits
    ? text
    : `${text.slice(0, MAX_SUMMARY - 1).replace(/[\ud800-\udbff]$/, "")}…`;
  return { outcome: "completed" as const, ...(summary && { summary }) };
}

/** The run's model. The host hears of every answer: it counts turns and money by it. */
function modelOf(
  { handle, job, tier }: RunParams,
  { host, llm, signal }: LoopOptions,
  tools: HostTools,
): Model {
  const model = llm.model(job, {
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

const isResume = (run: RunParams): run is ResumeParams => "state" in run;

/** Only a brief that the host vouches for reaches the model as it is (C-29). */
const inputOf = ({ brief, brief_trusted }: StartParams) =>
  brief_trusted ? brief : fenceUntrusted("brief", brief);

/** Hands in an answer that has a fixed form. Gives what the host finds wrong with it, or undefined when the run is over. */
async function submit({ handle }: RunParams, { host, signal }: LoopOptions, text: string) {
  signal.throwIfAborted();
  const proposal = jsonObject(text);
  const answer = proposal ? { outcome: "completed" as const, proposal } : completed(text);
  const result = await host.call("run.finish", { handle, ...answer });
  return result.status === "failed" ? { errors: result.content } : undefined;
}

async function attempt(run: RunParams, options: LoopOptions): Promise<LoopEnd> {
  let tools: HostTools | undefined;
  try {
    const paused: PausedRun | undefined = isResume(run) ? unpack(run) : undefined;
    const isApproved = isResume(run) && run.decision === "approved";
    tools = new HostTools(run, options, isApproved ? paused : undefined);
    const agent = new Agent({
      name: run.agent,
      instructions: systemTextOf(run),
      model: modelOf(run, options, tools),
      tools: tools.tools,
    });
    const runner = new Runner({
      tracingDisabled: true,
      // One after another: after an `interrupted` result no other call may go out.
      toolExecution: { maxFunctionToolConcurrency: 1 },
    });
    type Input = string | AgentInputItem[] | Awaited<ReturnType<typeof restore>>;
    let input: Input =
      paused && isResume(run)
        ? await restore(agent, paused, run.decision)
        : inputOf(run as StartParams);
    const go = (next: Input) =>
      runner.run(agent, next, {
        signal: options.signal,
        // Ends a run that goes in circles. The host counts too, and its count decides (C-12).
        maxTurns: run.max_turns,
      });
    for (;;) {
      const { state, finalOutput, history } = await go(input);
      if (tools.waiting) return { type: "paused", state: pack(run.run_id, tools.waiting, state) };
      if (!run.output_schema) return { type: "finished", ...completed(finalOutput ?? "") };
      // How often the agent may try again is up to the host.
      const refused = await submit(run, options, finalOutput ?? "");
      if (!refused) return { type: "gone" };
      input = [...history, user(refusedText(refused.errors))];
    }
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
