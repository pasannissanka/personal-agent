import { DataClass, RiskClass } from "@hn/spec-schema";
import { parseToolName } from "@hn/validate";

/** v1: only the main agent spawns, and what it spawns cannot (C-11, ADR-0014). */
export const MAX_SPAWN_DEPTH = 1;

/** What one run may do (C-10). A tool pattern is a full tool name, or a prefix that ends in `*`. */
export interface RunScope {
  readonly tools: readonly string[];
  readonly disallowedTools: readonly string[];
  /** The most private class the run may see: `local_only` is the highest clearance. */
  readonly dataClearance: DataClass;
  readonly riskCeiling: RiskClass;
  readonly maxTurns: number;
  readonly maxBudget: number;
  /** How many levels of subagents may still follow. */
  readonly spawnDepth: number;
}

export type PermissionErrorCode = "permission.invalid_scope" | "permission.depth_exceeded";

/** Messages never hold anything from the input (C-26). */
export class PermissionError extends Error {
  override readonly name = "PermissionError";
  readonly code: PermissionErrorCode;

  constructor(code: PermissionErrorCode, detail: string) {
    super(`${code}: ${detail}`);
    this.code = code;
  }
}

/** Only a trailing `*`, so that the overlap of two patterns is always the narrower one. */
export const isPattern = (value: unknown): value is string =>
  typeof value === "string" &&
  (/^[a-zA-Z0-9_-]{0,63}\*$/.test(value) || parseToolName(value) !== null);

/** Whether `pattern` matches everything that `other`, a name or a pattern, matches. */
export const covers = (pattern: string, other: string): boolean =>
  pattern.endsWith("*") ? other.startsWith(pattern.slice(0, -1)) : other === pattern;

export const isGranted = (scope: RunScope, tool: string): boolean =>
  scope.tools.some((p) => covers(p, tool)) && !scope.disallowedTools.some((p) => covers(p, tool));

/** From least to most. */
const RISKS = RiskClass.options;
const CLEARANCES = DataClass.options.toReversed();

const lower = <T>(order: readonly T[], a: T, b: T): T =>
  order.indexOf(a) < order.indexOf(b) ? a : b;

export const isAbove = (risk: RiskClass, ceiling: RiskClass): boolean =>
  RISKS.indexOf(risk) > RISKS.indexOf(ceiling);

/** A checked copy, so that a later change to the input cannot widen it. */
export function parseScope(scope: RunScope): RunScope {
  const { tools, disallowedTools, dataClearance, riskCeiling, maxTurns, maxBudget, spawnDepth } =
    (scope ?? {}) as RunScope;
  const valid =
    [tools, disallowedTools].every((list) => Array.isArray(list) && list.every(isPattern)) &&
    CLEARANCES.includes(dataClearance) &&
    RISKS.includes(riskCeiling) &&
    [maxTurns, spawnDepth].every((n) => Number.isSafeInteger(n) && n >= 0) &&
    Number.isFinite(maxBudget) &&
    maxBudget >= 0;
  if (!valid) throw new PermissionError("permission.invalid_scope", "a field is not valid");
  return Object.freeze({
    tools: Object.freeze([...tools]),
    disallowedTools: Object.freeze([...disallowedTools]),
    dataClearance,
    riskCeiling,
    maxTurns,
    maxBudget,
    spawnDepth,
  });
}

/** The scope of a run that has no parent. */
export function mintScope(request: RunScope): RunScope {
  const scope = parseScope(request);
  return parseScope({ ...scope, spawnDepth: Math.min(scope.spawnDepth, MAX_SPAWN_DEPTH) });
}

/** The scope of a subagent's run: what both its parent and its own definition grant (C-11). */
export function childScope(parent: RunScope, request: RunScope): RunScope {
  const p = parseScope(parent);
  const r = parseScope(request);
  if (p.spawnDepth === 0) {
    throw new PermissionError("permission.depth_exceeded", "this run cannot have a subagent");
  }
  const shared = p.tools.flatMap((a) =>
    r.tools.flatMap((b) => (covers(a, b) ? [b] : covers(b, a) ? [a] : [])),
  );
  return parseScope({
    tools: [...new Set(shared)],
    disallowedTools: [...new Set([...p.disallowedTools, ...r.disallowedTools])],
    dataClearance: lower(CLEARANCES, p.dataClearance, r.dataClearance),
    riskCeiling: lower(RISKS, p.riskCeiling, r.riskCeiling),
    maxTurns: Math.min(p.maxTurns, r.maxTurns),
    maxBudget: Math.min(p.maxBudget, r.maxBudget),
    spawnDepth: Math.min(p.spawnDepth - 1, r.spawnDepth),
  });
}
