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

/**
 * Every spec `pnpm specs:gen` emits, by spec id (kebab-case). Each becomes specs/dist/<id>.schema.json,
 * the validator of record (ADR-0009). Add a spec here to publish it.
 */
export const specs: Readonly<Record<string, z.ZodType>> = Object.freeze({
  "data-class": DataClass,
});
