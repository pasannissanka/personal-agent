/** What hostd puts into the context of a run besides the brief (docs/architecture/03-context-and-memory.md). */
import type { DataClass, ModelRouting } from "@hn/spec-schema";
import type { ContextLayer } from "../memory/index";
import { harnessPromptOf } from "./definition";
import { isMorePrivate, type Run, raise } from "./runs";
import { DispatchError, type DispatchOptions } from "./types";

export interface Context {
  /** L0. */
  readonly harness: string;
  /** L1. */
  readonly home?: ContextLayer;
  /** The agent's notes, the second part of L2. */
  readonly notes?: ContextLayer;
}

export const jobOf = (run: Run) => (run.parent ? "subagent_default" : "main_agent");

/**
 * The most private class that the run may see and its model may too. Without the second part, one private note would
 * raise the mark of the run so far that the gateway refuses every model call.
 */
export function limitOf(run: Run, routing: ModelRouting | undefined): DataClass {
  const job = routing?.jobs[jobOf(run)];
  const own = job?.tier === "inherit" ? run.tier : job?.tier;
  const tier = run.tier === "local" ? "local" : own;
  const max = tier && tier !== "inherit" ? routing?.tiers[tier].maxDataClass : undefined;
  return [job?.maxDataClass, max].reduce<DataClass>(
    (limit, other) => (other && isMorePrivate(limit, other) ? other : limit),
    run.scope.dataClearance,
  );
}

/**
 * The layers as they are now, for a start and for a resume. Nothing above the run's clearance is in them, and what is
 * in them counts for its mark (C-04).
 */
export function contextFor(
  run: Run,
  { registry, memory, egress }: Pick<DispatchOptions, "registry" | "memory" | "egress">,
): Context {
  const harness = harnessPromptOf(registry);
  if (!harness) throw new DispatchError("dispatch.no_harness_prompt", "no core pack is in force");
  const { dataClass, ...layers } = memory.layers(run.agent, limitOf(run, egress.routing));
  raise(run, dataClass);
  return { harness, ...layers };
}
