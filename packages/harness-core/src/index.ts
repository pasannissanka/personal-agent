/**
 * @hn/harness-core: Harness runtime library: loop, context, tool-name grammar, subagents, hook event emission.
 * Zone: runtime · Workstream: WS04 · Constraints: C-01, C-11, C-12, C-24, C-29
 * Architecture: docs/architecture/02-harness.md
 */
export const PACKAGE_NAME = "@hn/harness-core" as const;

export { fenceUntrusted } from "./context/fence";
export { runLoop } from "./loop/run";
export type {
  AgentProfile,
  LoopEnd,
  LoopHost,
  LoopOptions,
  RunParams,
  StopReason,
  ToolDefinition,
} from "./loop/types";
