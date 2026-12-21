/**
 * @hn/validate: Shared validators over spec-schema.
 * Zone: shared · Workstream: WS01 · Constraints: C-14, C-18, C-24
 * Architecture: docs/architecture/11-contracts.md
 */
import { specs, TOOL_NAME_CHARSET, TOOL_NAME_GRAMMAR } from "@hn/spec-schema";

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

/** Every registered spec id, sorted (the keys of `specs`; specs/dist holds one schema per id). */
export const SPEC_IDS: readonly string[] = Object.freeze(Object.keys(specs).sort());

export interface SpecIssue {
  code: string;
  path: (string | number)[];
}

export type SpecResult = { ok: true; value: unknown } | { ok: false; issues: SpecIssue[] };

/**
 * Validate `value` against spec `id` with its Zod source, refinements included (C-18). The one validator for
 * spec-shaped input such as model output and IPC frames; never `JSON.parse` plus a cast. Throws on an unknown id.
 */
export function validateSpec(id: string, value: unknown): SpecResult {
  const schema = Object.hasOwn(specs, id) ? specs[id] : undefined;
  if (schema === undefined) throw new Error(`validateSpec: unknown spec id ${JSON.stringify(id)}`);
  const r = schema.safeParse(value);
  if (r.success) return { ok: true, value: r.data };
  return {
    ok: false,
    issues: r.error.issues.map((i) => ({
      code: i.code,
      path: i.path.map((p) => (typeof p === "number" ? p : String(p))),
    })),
  };
}
