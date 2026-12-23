import type { Model } from "@openai/agents-core";
import type { JobContext } from "./routing";

/** Gives the Agents SDK a model for a job. Callers name jobs and tiers, never model IDs (C-27). */
export interface LlmProvider {
  /**
   * The model tries the job's targets in order and throws `llm.queued` when none is left. Only an unreachable or
   * overloaded target (no connection, 408, 429, 5xx) leads to the next one; a refusal, a bad response, an abort or a
   * failure after the first streamed event does not.
   */
  model(job: string, context: JobContext): Model;
}
