/**
 * @hn/spec-schema: Zod 4 source of truth for all specs; emits committed JSON Schema; types are z.infer.
 * Zone: shared · Workstream: WS01 · Constraints: C-18, C-24
 * Architecture: docs/architecture/11-contracts.md
 */
import { z } from "zod";

export const PACKAGE_NAME = "@hn/spec-schema" as const;

/** Data class of a row or spec field (docs/glossary.md, docs/design/privacy.md, C-04). No default. */
export const DataClass = z.enum(["local_only", "pseudonymizable", "shareable"]);
export type DataClass = z.infer<typeof DataClass>;

/** C-14: every tool name fits provider function-name limits. Re-exported by @hn/validate. */
export const TOOL_NAME_CHARSET = /^[a-zA-Z0-9_-]{1,64}$/;

// An ID (MCP server, pack, tool): no `__`, no leading or trailing `_`, so `__` always separates tiers.
const ID = "[A-Za-z0-9-]+(?:_[A-Za-z0-9-]+)*";
const CORE = "[a-z][a-z0-9]*(?:_[a-z0-9]+)*";

/**
 * C-14 tool-name grammar: core `snake_case`, `mcp__<server>__<tool>`, `pack__<pack>__<name>`
 * (docs/architecture/04-tools-permissions-hooks.md). Stateless: no g or y flag.
 */
export const TOOL_NAME_GRAMMAR = new RegExp(`^(?:${CORE}|mcp__${ID}__${ID}|pack__${ID}__${ID})$`);

/** A tool name of any tier (C-14). Length 1..64 as well as the grammar. */
export const ToolName = z.string().min(1).max(64).regex(TOOL_NAME_GRAMMAR);
export type ToolName = z.infer<typeof ToolName>;

/**
 * The core tools shipped with the app: exactly the table in docs/architecture/04 (a test keeps them in
 * step). catalog_search, catalog_get and validate_pack are pack-architect tools (OQ-10).
 */
export const CoreToolName = z.enum([
  "query",
  "get_entity",
  "search",
  "propose",
  "solve",
  "memory",
  "skill",
  "run_skill_script",
  "ask_user",
  "run_subagent",
  "propose_pack",
  "catalog_search",
  "catalog_get",
  "validate_pack",
]);
export type CoreToolName = z.infer<typeof CoreToolName>;

/**
 * Every spec `pnpm specs:gen` emits, by spec id (kebab-case). Each becomes specs/dist/<id>.schema.json,
 * the validator of record (ADR-0009). Add a spec here to publish it.
 */
export const specs: Readonly<Record<string, z.ZodType>> = Object.freeze({
  "core-tool-name": CoreToolName,
  "data-class": DataClass,
  "tool-name": ToolName,
});
