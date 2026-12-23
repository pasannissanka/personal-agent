# @hn/tool-schema-compat — Checks schema compatibility and the version-bump rule between spec revisions

Zone: dev · Workstream: WS01 · Active from: P0 · Status: v1 (classifies changes; enforces the bump rule in `pnpm specs:check`)

## Purpose

Checks schema compatibility and the version-bump rule between spec revisions.

## Owns / does not own

Owns: this CLI. Does not own: the inputs it checks.

## May import / must not import

May import: specs (C-24). .dependency-cruiser.cjs is authoritative.

## Invariants

- MUST be deterministic and exit non-zero on violation.
- A schema keyword it does not know counts as breaking; never add one to the ignored list to get a change through.

## Commands

- `node tools/schema-compat/src/main.ts check [--base <ref>]` (default `origin/main`)
- `node tools/schema-compat/src/main.ts <old.schema.json> <new.schema.json>` (report only)
- `pnpm --filter @hn/tool-schema-compat typecheck|test|lint`

## Tests

Vitest, colocated `src/**/*.test.ts`: classification over inline and real `specs/dist` schemas, the bump rule, and the report. `main.ts` holds only git and file reads.

## Read first

docs/architecture/11-contracts.md
