/**
 * @hn/validate: Shared validators over spec-schema.
 * Zone: shared · Workstream: WS01 · Constraints: C-14, C-24
 * Architecture: docs/architecture/11-contracts.md
 */
import { TOOL_NAME_CHARSET, TOOL_NAME_GRAMMAR } from "@hn/spec-schema";

export const PACKAGE_NAME = "@hn/validate" as const;

/** The C-14 grammar constants; one definition, in @hn/spec-schema. */
export { TOOL_NAME_CHARSET, TOOL_NAME_GRAMMAR };

export type ParsedToolName =
  | { tier: "core"; name: string }
  | { tier: "mcp"; server: string; tool: string }
  | { tier: "pack"; pack: string; name: string };

/** Split a tool name into its tier and parts (C-14), or null when it breaks the grammar. */
export function parseToolName(name: string): ParsedToolName | null {
  if (name.length > 64 || !TOOL_NAME_GRAMMAR.test(name)) return null;
  const parts = name.split("__");
  if (parts.length === 1) return { tier: "core", name };
  const [prefix, a, b] = parts as [string, string, string];
  return prefix === "mcp"
    ? { tier: "mcp", server: a, tool: b }
    : { tier: "pack", pack: a, name: b };
}
