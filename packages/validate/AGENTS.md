# @hn/validate — Shared validators over spec-schema

Zone: shared · Workstream: WS01 · Active from: P0 · Status: tool-name grammar (C-14) and `validateSpec` live

## Purpose

Shared validators over spec-schema.

## Owns / does not own

Owns: validation functions. Does not own: schemas.

## May import / must not import

May import: spec-schema. Must not import: node:/bun:, react (C-24). .dependency-cruiser.cjs is authoritative.

## Invariants

- MUST stay platform-neutral (C-24).
- The C-14 grammar constants are defined once in @hn/spec-schema and re-exported here; `parseToolName` splits a name into tier and parts.
- `validateSpec(id, value)` runs the registered Zod spec (refinements included) and returns typed issues; `SPEC_IDS` lists the ids.

## Commands

- `pnpm --filter @hn/validate typecheck|test|lint`

## Tests

Vitest, colocated `src/**/*.test.ts`. `C-14 tool-name grammar` runs over specs/fixtures/tool-names; `conformance.test.ts` runs every spec fixture of the latest version (both loaded through @hn/testkit).

## Read first

docs/architecture/11-contracts.md
