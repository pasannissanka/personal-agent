# @hn/validate — Shared validators over spec-schema

Zone: shared · Workstream: WS01 · Active from: P1 · Status: stub

## Purpose

Shared validators over spec-schema.

## Owns / does not own

Owns: validation functions. Does not own: schemas.

## May import / must not import

May import: spec-schema. Must not import: node:/bun:, react (C-24). .dependency-cruiser.cjs is authoritative.

## Invariants

- MUST stay platform-neutral (C-24).

## Commands

- `pnpm --filter @hn/validate typecheck|test|lint`

## Tests

Vitest, colocated `src/**/*.test.ts`. Stub test asserts PACKAGE_NAME only.

## Read first

docs/architecture/11-contracts.md
