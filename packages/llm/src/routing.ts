import type { ModelRouting, ModelTier } from "@hn/spec-schema";
import { LlmError } from "./errors";

export type Tier = Exclude<ModelTier, "inherit">;

export interface JobContext {
  /** The run's host-minted scope handle (C-10): the gateway ties each call to its run by it. */
  run: string;
  /** The tier the calling run uses. An `inherit` job runs on it. */
  parent?: Tier;
  /** The user is offline-only: nothing may go to a cloud tier. */
  offline?: boolean;
}

/** One model call the job may make: its own tier first, then its own fallback list. */
export interface Target {
  job: string;
  tier: Tier;
  modelId: string;
}

/** The targets of a job, in order. An empty list means the call can only be queued. */
export function targetsFor(routing: ModelRouting, job: string, context: JobContext): Target[] {
  const entry = Object.hasOwn(routing.jobs, job) ? routing.jobs[job] : undefined;
  if (entry === undefined || entry.model === "embedding")
    throw new LlmError("llm.unknown_job", "the routing has no chat job of that name");
  const own = entry.tier === "inherit" ? context.parent : entry.tier;
  if (own === undefined)
    throw new LlmError("llm.no_parent", "an inherit job needs the tier of the calling run");

  const tiers: Tier[] = context.offline
    ? [entry.offlineTier ?? own].filter((tier) => tier === "local")
    : [own, ...entry.fallback.filter((tier) => tier !== "queue")];
  return tiers.flatMap((tier) => {
    const modelId = routing.tiers[tier].models[entry.model ?? "text"];
    return modelId === undefined ? [] : [{ job, tier, modelId }];
  });
}
