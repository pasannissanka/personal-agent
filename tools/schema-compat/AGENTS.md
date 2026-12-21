# @hn/tool-schema-compat — Checks schema compatibility and the version-bump rule between spec revisions

Zone: dev · Workstream: WS01 · Active from: P0 · Status: stub (reports added and removed fields; bump rule from WS01-P1-01)

## Purpose

Checks schema compatibility and the version-bump rule between spec revisions.

## Owns / does not own

Owns: this CLI. Does not own: the inputs it checks.

## May import / must not import

May import: specs (C-24). .dependency-cruiser.cjs is authoritative.

## Invariants

- MUST be deterministic and exit non-zero on violation.

## Commands

- `node tools/schema-compat/src/main.ts <old.schema.json> <new.schema.json>` (from the repo root)
- `pnpm --filter @hn/tool-schema-compat typecheck|test|lint`

## Tests

Vitest, colocated `src/**/*.test.ts`: field-path diff over inline and real `specs/dist` schemas, and the CLI.

## Read first

docs/architecture/11-contracts.md
