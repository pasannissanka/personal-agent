/** What hostd puts into the context of a run besides the brief (docs/architecture/03-context-and-memory.md). */
import type { DataClass, IpcHostRequest, ModelRouting } from "@hn/spec-schema";
import type { ContextLayer } from "../memory/index";
import { isGranted } from "../permissions/scope";
import { type Definition, definitionsIn, systemPromptOf } from "./definition";
import { isMorePrivate, mostPrivate, type Run, raise } from "./runs";
import { DispatchError, type DispatchOptions } from "./types";

type StartParams = Extract<IpcHostRequest, { method: "run.start" }>["params"];
type AgentList = NonNullable<StartParams["agents"]>;

/** The tool that starts a subagent. */
const SPAWN_TOOL = "run_subagent";
/** The most agents in the list. The vendor's come first, then the others by id. */
export const MAX_AGENTS = 32;

export interface Context {
  /** L0. */
  readonly harness: string;
  /** L1. */
  readonly home?: ContextLayer;
  /** The agent's notes, the second part of L2. */
  readonly notes?: ContextLayer;
  /** The agents that the run may start, also part of L2. */
  readonly agents?: AgentList;
  /** What was said before in the conversation of the run. */
  readonly earlier?: StartParams["earlier"];
  /** How to keep the session, L4, below the window of the model. */
  readonly compaction?: StartParams["compaction"];
}

/** For a tier whose `contextTokens` is not in the routing: small enough for the usual models. */
const DEFAULT_WINDOW = { local: 8192, small: 128_000, large: 128_000 } as const;
/** The part of the window from which a summary replaces the older turns. */
const COMPACT_AT = 0.7;
const COMPACTION_JOB = "compaction";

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

/** The run's own tier. The routing says it for a run that inherits. */
export function tierOf(run: Run, routing: ModelRouting | undefined): Run["tier"] {
  const own = routing?.jobs[jobOf(run)]?.tier;
  return run.tier === "local" || own === undefined || own === "inherit" ? run.tier : own;
}

/** The smallest window counts: a call can move to any tier of its job. */
function compactionFor(
  run: Run,
  { registry, egress }: Pick<DispatchOptions, "registry" | "egress">,
) {
  const instructions = systemPromptOf(registry, "compaction");
  const { routing } = egress;
  if (!instructions || !routing?.jobs[COMPACTION_JOB]) return undefined;
  const fallback = run.tier === "local" ? [] : (routing.jobs[jobOf(run)]?.fallback ?? []);
  const windows = [tierOf(run, routing), ...fallback].flatMap((tier) =>
    tier === "inherit" || tier === "queue"
      ? []
      : [routing.tiers[tier].contextTokens ?? DEFAULT_WINDOW[tier]],
  );
  if (windows.length === 0) return undefined;
  return { instructions, at_tokens: Math.floor(Math.min(...windows) * COMPACT_AT) };
}

/**
 * The agents to offer to the run. It says what hostd would allow; the limits themselves are in `Runs.add` (C-11). One
 * is missing when its description is more private than
 * `limit`, or when its run would be refused because it may not see what this run has seen by then (C-04).
 */
function agentsFor(run: Run, registry: DispatchOptions["registry"], limit: DataClass) {
  if (run.scope.spawnDepth === 0 || !isGranted(run.scope, SPAWN_TOOL)) return undefined;
  const isCleared = ({ dataClearance, dataClass }: Definition, mark: DataClass) =>
    dataClearance !== undefined &&
    !isMorePrivate(mostPrivate([mark, dataClass]), dataClearance) &&
    !isMorePrivate(mostPrivate([mark, dataClass]), run.scope.dataClearance);
  const known = definitionsIn(registry)
    .filter(([id, d]) => id !== run.agent && d.output !== "unknown" && isCleared(d, run.mark))
    .filter(([, d]) => d.description !== undefined && !isMorePrivate(d.dataClass, limit))
    .sort(([a, x], [b, y]) => Number(y.isVendors) - Number(x.isVendors) || (a < b ? -1 : 1));
  // The descriptions themselves can raise the mark above what some of the agents may see.
  const mark = mostPrivate([run.mark, ...known.map(([, d]) => d.dataClass)]);
  const all = known.filter(([, d]) => isCleared(d, mark));
  const listed = all.slice(0, MAX_AGENTS);
  if (listed.length === 0) return undefined;
  const agents: AgentList = {
    entries: listed.map(([id, d]) => ({
      id,
      description: d.description as string,
      trusted: d.isVendors,
    })),
    left_out: all.length - listed.length,
  };
  return {
    agents,
    dataClass: mostPrivate(listed.map(([, d]) => d.dataClass)),
    isTrusted: listed.every(([, d]) => d.isTrusted),
  };
}

/**
 * The layers as they are now, for a start and for a resume. Nothing above the run's clearance is in them, and what is
 * in them counts for its marks (C-04, C-19).
 */
export function contextFor(
  run: Run,
  {
    registry,
    memory,
    egress,
    earlier,
  }: Pick<DispatchOptions, "registry" | "memory" | "egress" | "earlier">,
): Context {
  const harness = systemPromptOf(registry, "harness");
  if (!harness) throw new DispatchError("dispatch.no_harness_prompt", "no core pack is in force");
  const limit = limitOf(run, egress.routing);
  const { dataClass, ...layers } = memory.layers(run.agent, limit);
  raise(run, dataClass);
  const before = run.conversation && earlier?.(run.conversation, run.id, limit);
  if (before) {
    raise(run, before.dataClass);
    run.untrusted ||= before.untrusted;
  }
  const known = agentsFor(run, registry, limit);
  if (known) raise(run, known.dataClass);
  if (known && !known.isTrusted) run.untrusted = true;
  const compaction = compactionFor(run, { registry, egress });
  return {
    harness,
    ...layers,
    ...(before && { earlier: before.earlier }),
    ...(known && { agents: known.agents }),
    ...(compaction && { compaction }),
  };
}
