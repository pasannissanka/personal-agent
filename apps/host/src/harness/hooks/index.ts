/**
 * hostd module `harness/hooks`: runs the host's own hooks on lifecycle events. A hook can only make a decision
 * stricter. Owning workstream: WS02. Constraints: C-12.
 * Architecture: docs/architecture/04-tools-permissions-hooks.md (see CONSTRAINTS.md for rules).
 */
import type { DataClass, RiskClass } from "@hn/spec-schema";
import { type Decision, OUTCOMES, type Outcome } from "../permissions/index";

export const HOOK_EVENTS = [
  "SessionStart",
  "PreToolUse",
  "PostToolUse",
  "SubagentStart",
  "SubagentStop",
  "PreCompact",
  "Stop",
] as const;
type EventName = (typeof HOOK_EVENTS)[number];

/** Built by the host. What agentd reports is an input to it, never a decision. */
export type HookEvent =
  | { name: "PreToolUse"; runId: string; tool: string; risk: RiskClass; args: unknown }
  | { name: "PostToolUse"; runId: string; tool: string; risk: RiskClass; dataClass: DataClass }
  | { name: Exclude<EventName, "PreToolUse" | "PostToolUse">; runId: string };

export interface Hook {
  on: readonly EventName[];
  /** `allow` means no objection. Synchronous, because nothing here can time out. */
  run: (event: HookEvent) => Outcome;
}

export type HookDecision = Decision | { outcome: "deny"; code: "hook_denied" };

/** None is needed yet. Hooks from packs arrive with CEL in P4 (ADR-0028). */
export const BUILT_IN_HOOKS: readonly Hook[] = Object.freeze([]);

/**
 * The strictest of `decision` and what every hook for this event says. Never throws: whatever cannot be evaluated is
 * denied (C-12). After a tool has run, `deny` means that its result must not be used.
 */
export function runHooks(
  decision: Decision,
  event: HookEvent,
  hooks: readonly Hook[] = BUILT_IN_HOOKS,
): HookDecision {
  try {
    if (decision.outcome === "deny") return decision;
    const outcomes: Outcome[] = [decision.outcome];
    for (const hook of hooks) {
      // A copy for each, so that a hook cannot change the call for the next one or for dispatch.
      if (hook.on.includes(event.name)) outcomes.push(hook.run(structuredClone(event)));
    }
    const known = HOOK_EVENTS.includes(event.name) && outcomes.every((o) => OUTCOMES.includes(o));
    if (known && outcomes.every((o) => o === "allow")) return { outcome: "allow" };
    // Only a call that has not run yet can wait for an approval.
    if (known && !outcomes.includes("deny") && event.name === "PreToolUse") {
      return { outcome: "ask" };
    }
  } catch {
    // Its error could hold content (C-26).
  }
  return { outcome: "deny", code: "hook_denied" };
}
