import { RiskClass } from "@hn/spec-schema";
import { parseToolName } from "@hn/validate";
import { answerOf, readRules } from "./rules";
import { isAbove, isGranted, parseScope, type RunScope } from "./scope";

/** The codes are those of a `denied` IPC response. */
export type Decision =
  | { outcome: "allow" | "ask" }
  | { outcome: "deny"; code: "scope_denied" | "depth_exceeded" | "rule_denied" };

export interface ToolCall {
  tool: string;
  /** From the host's own tables or the connector's manifest, never from agentd. */
  risk: RiskClass;
}

const deny = (code: (Decision & { outcome: "deny" })["code"]): Decision => ({
  outcome: "deny",
  code,
});

function evaluate(scope: RunScope, call: ToolCall, ruleBodies: () => readonly unknown[]): Decision {
  const { tool, risk } = call;
  // A String object passes the grammar but equals no name in a rule.
  if (typeof tool !== "string" || !parseToolName(tool) || !isGranted(scope, tool))
    return deny("scope_denied");
  if (!RiskClass.options.includes(risk)) return deny("rule_denied");
  if (isAbove(risk, scope.riskCeiling)) return deny("scope_denied");
  if (tool === "run_subagent" && scope.spawnDepth === 0) return deny("depth_exceeded");

  const outcome = answerOf(readRules(ruleBodies()), tool, risk);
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
