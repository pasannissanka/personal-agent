# @hn/validate — Shared validators over spec-schema

Zone: shared · Workstream: WS01 · Active from: P0 · Status: v0 live (specs, tool names, data classes, agents, surfaces, queries)

## Purpose

Shared validators over spec-schema.

## Owns / does not own

Owns: validation functions. Does not own: schemas.

## May import / must not import

May import: spec-schema. Must not import: node:/bun:, react (C-24). .dependency-cruiser.cjs is authoritative.

## Invariants

- MUST stay platform-neutral (C-24).
- The C-14 grammar constants are defined once in @hn/spec-schema and re-exported here; `parseToolName` splits a name into tier and parts.
- Validators return `Issue[]` (`code`, JSON `path`) and never throw on input. A path can hold input keys, so never log it (C-26).
- `validate(id, value)` runs the registered Zod spec, refinements included; `SPEC_IDS` lists the ids.
- `validateToolName(name, known)` rejects malformed and unknown tools (C-14); only `CoreToolName` defines core tools.
- `validateAgent(body, …)` checks an agent object: its spec, its names, and who may list `run_subagent` (C-11); `author` must be who really sent it. `validateOutput(name, value)` checks an answer against the spec that `outputSchema` names (ADR-0049).
- `validateSurface(body)` checks a surface: its spec, then that its components form one tree of limited size and that its pointers name its queries. Callers use the value it returns. It does not know the registry (C-15).
- `resultShape(query)` says what a valid `query` body gives, for `lintSurface`, from the spec alone.
- `validateDataClasses(schema)` rejects a JSON Schema field without a data class (C-04), and any `$ref` or keyword that could hide one. It covers declared fields only: an open object can still hold others.

## Commands

- `pnpm --filter @hn/validate typecheck|test|lint`

## Tests

Vitest, colocated `src/**/*.test.ts`. `C-14 tool-name grammar` runs over specs/fixtures/tool-names; `conformance.test.ts` runs every spec fixture of the latest version (both loaded through @hn/testkit).

## Read first

docs/architecture/11-contracts.md
