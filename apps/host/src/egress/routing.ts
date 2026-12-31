import { readFileSync } from "node:fs";
import { DataClass, type ModelRouting } from "@hn/spec-schema";
import { validate } from "@hn/validate";
import type { CallingRun } from "./types";

const TIERS = ["local", "small", "large"] as const;
type Tier = (typeof TIERS)[number];

/** Undefined when there is no valid file. Then nothing can be routed. */
export function loadRouting(file: string): ModelRouting | undefined {
  try {
    const result = validate("model-routing", JSON.parse(readFileSync(file, "utf8")));
    return result.ok ? (result.value as ModelRouting) : undefined;
  } catch {
    return undefined;
  }
}

export interface Route {
  isLocal: boolean;
  provider: string;
  /** As the provider knows it. */
  model: string;
  /** USD for a million tokens. */
  price: { input: number; output: number };
}

export const isMorePrivate = (a: DataClass, b: DataClass): boolean =>
  DataClass.options.indexOf(a) < DataClass.options.indexOf(b);

/**
 * Where a job may go. The caller only picks among the tiers that the routing gives the job. The tier decides whether
 * the call leaves the node and how private the run may be; the job can only tighten that (C-04).
 */
export function routeOf(
  routing: ModelRouting | undefined,
  jobName: string | null,
  tierName: string | null,
  run: CallingRun,
): Route | undefined {
  const tier: Tier | undefined = TIERS.find((t) => t === tierName);
  if (!routing || !tier || jobName === null || !Object.hasOwn(routing.jobs, jobName)) return;
  const job = routing.jobs[jobName];
  if (!job || job.model === "embedding") return;
  const own = job.tier === "inherit" ? run.tier : job.tier;
  if (![own, job.offlineTier, ...job.fallback].includes(tier)) return;

  const isLocal = tier === "local";
  // A draft has placeholders for the cloud models. A run on the local tier stays on this node under any job.
  if (!isLocal && (routing.status !== "active" || run.tier === "local")) return;
  const { provider, models, maxDataClass, pricePerMtokUsd } = routing.tiers[tier];
  const limits = [maxDataClass, job.maxDataClass ?? maxDataClass];
  if (limits.some((limit) => isMorePrivate(run.mark, limit))) return;
  const model = models[job.model ?? "text"];
  // Only a draft lacks prices, and a draft reaches the local tier alone.
  const price = { input: pricePerMtokUsd.input ?? 0, output: pricePerMtokUsd.output ?? 0 };
  if (model === undefined) return;
  // The prefix, `local:` or `cloud:`, is only for the reader of the file.
  return { isLocal, provider, model: model.slice(model.indexOf(":") + 1), price };
}
