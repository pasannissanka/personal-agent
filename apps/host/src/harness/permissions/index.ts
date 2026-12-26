/**
 * hostd module `harness/permissions`: what a run may do, and whether a call is allowed, needs approval or is denied.
 * Owning workstream: WS02. Constraints: C-10, C-11, C-12, C-13.
 * Architecture: docs/architecture/04-tools-permissions-hooks.md (see CONSTRAINTS.md for rules).
 */
export { type Decision, decide, type ToolCall } from "./decide";
export {
  canMatch,
  compareRules,
  isRuleBody,
  OUTCOMES,
  type Outcome,
  type Rule,
  type RuleChange,
} from "./rules";
export {
  childScope,
  MAX_SPAWN_DEPTH,
  mintScope,
  PermissionError,
  type PermissionErrorCode,
  type RunScope,
} from "./scope";
