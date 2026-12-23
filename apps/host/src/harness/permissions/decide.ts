import { RiskClass } from "@hn/spec-schema";
import { parseToolName } from "@hn/validate";
import { covers, isAbove, isGranted, isPattern, parseScope, type RunScope } from "./scope";

/** From loosest to strictest. */
export const OUTCOMES = ["allow", "ask", "deny"] as const;
export type Outcome = (typeof OUTCOMES)[number];

/** The codes are those of a `denied` IPC response. */
export type Decision =
  | { outcome: "allow" | "ask" }
  | { outcome: "deny"; code: "scope_denied" | "depth_exceeded" | "rule_denied" };

export interface ToolCall {
  tool: string;
  /** From the host's own tables or the connector's manifest, never from agentd. */
  risk: RiskClass;
}

const DEFAULTS: Record<RiskClass, Outcome> = {
  read: "allow",
  draft: "allow",
  reversible: "allow",
  irreversible: "ask",
  money: "deny",
};

const deny = (code: (Decision & { outcome: "deny" })["code"]): Decision => ({
  outcome: "deny",
  code,
});

const isListOf = (value: unknown, isItem: (item: unknown) => boolean): value is unknown[] =>
  Array.isArray(value) && value.length > 0 && value.every(isItem);

function object(value: unknown, keys: readonly string[]): Record<string, unknown> {
  const known =
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).every((key) => keys.includes(key));
  // Skipping a part that this build does not know could drop a `deny`.
  if (!known) throw new Error("unknown rule shape");
  return value as Record<string, unknown>;
}

/** The effect of one rule on a call, if it matches. Throws when the rule is malformed, also when it does not match. */
function effectOf(value: unknown, call: ToolCall): Outcome | undefined {
  const { effect, tools, risk } = object(value, ["effect", "tools", "risk"]);
  const valid =
    OUTCOMES.includes(effect as Outcome) &&
    (tools !== undefined || risk !== undefined) &&
    (tools === undefined || isListOf(tools, isPattern)) &&
    (risk === undefined || isListOf(risk, (r) => RiskClass.options.includes(r as RiskClass)));
  if (!valid) throw new Error("malformed rule");
  const matches =
    ((tools as string[] | undefined)?.some((p) => covers(p, call.tool)) ?? true) &&
    ((risk as RiskClass[] | undefined)?.includes(call.risk) ?? true);
  return matches ? (effect as Outcome) : undefined;
}

function evaluate(scope: RunScope, call: ToolCall, ruleBodies: () => readonly unknown[]): Decision {
  const { tool, risk } = call;
  // A String object passes the grammar but equals no name in a rule.
  const name = typeof tool === "string" ? parseToolName(tool) : null;
  if (!name || !isGranted(scope, tool)) return deny("scope_denied");
  if (!RiskClass.options.includes(risk)) return deny("rule_denied");
  if (isAbove(risk, scope.riskCeiling)) return deny("scope_denied");
  if (tool === "run_subagent" && scope.spawnDepth === 0) return deny("depth_exceeded");

  const bodies: unknown = ruleBodies();
  if (!Array.isArray(bodies)) throw new Error("no rules");
  const effects = bodies.flatMap((body) => {
    const { rules } = object(body, ["rules"]);
    if (!Array.isArray(rules)) throw new Error("malformed rules");
    return rules.map((rule) => effectOf(rule, { tool, risk }));
  });
  // An MCP server writes to someone else's system, where the host has no undo.
  const isExternal = name.tier === "mcp" && risk === "reversible";
  effects.push(isExternal ? "ask" : DEFAULTS[risk]);
  // The strictest wins, so no rule can loosen a default or another rule (C-12).
  const outcome = OUTCOMES.findLast((o) => effects.includes(o));
  return outcome === "allow" || outcome === "ask" ? { outcome } : deny("rule_denied");
}

/**
 * Whether a run may make a call. `ruleBodies` returns the bodies of the active `permission` objects. Never throws:
 * whatever cannot be evaluated is denied (C-12). `ask` means that this exact call needs an approval (C-13).
 *
 * Not checked here: the data class of what the call touches, and turns and budget already spent. Dispatch does that.
 */
export function decide(
  scope: RunScope,
  call: ToolCall,
  ruleBodies: () => readonly unknown[],
): Decision {
  let checked: RunScope;
  try {
    checked = parseScope(scope);
  } catch {
    return deny("scope_denied");
  }
  try {
    return evaluate(checked, call, ruleBodies);
  } catch {
    return deny("rule_denied");
  }
}
