/**
 * @hn/llm: Model provider abstraction (OpenAI Agents SDK behind it), tiers and routing, recorded-response provider.
 * Zone: runtime · Workstream: WS04 · Constraints: C-03, C-24, C-27
 * Architecture: docs/architecture/02-harness.md
 */
export const PACKAGE_NAME = "@hn/llm" as const;

export { type Cassette, cassetteFor } from "./cassette";
export { LlmError, type LlmErrorCode } from "./errors";
export { type GatewayOptions, GatewayProvider, type ModelFetch } from "./gateway";
export { silenceSdk } from "./job-model";
export type { LlmProvider } from "./provider";
export { type ReplayOptions, ReplayProvider } from "./replay";
export { type JobContext, type Target, type Tier, targetsFor } from "./routing";
