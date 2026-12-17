# @hn/spec-schema — Zod 4 source of truth for all specs; emits committed JSON Schema; types are z

Zone: shared · Workstream: WS01 · Active from: P1 · Status: stub

## Purpose

Zod 4 source of truth for all specs; emits committed JSON Schema; types are z.infer.

## Owns / does not own

Owns: schemas, catalog metadata. Does not own: runtime logic or generated outputs (specs/dist).

## May import / must not import

May import: npm zod only. Must not import: any @hn package, node:/bun:, react (C-18, C-24). .dependency-cruiser.cjs is authoritative.

## Invariants

- MUST import only zod (C-18).
- Banned constructs per docs/architecture/11-contracts.md.

## Commands

- `pnpm --filter @hn/spec-schema typecheck|test|lint`

## Tests

Vitest, colocated `src/**/*.test.ts`. Stub test asserts PACKAGE_NAME only.

## Read first

docs/architecture/11-contracts.md; ADR-0009
