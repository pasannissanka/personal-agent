# @hn/ui-catalog — Concrete UI components implementing the catalog

Zone: client · Workstream: WS07 · Active from: P3 · Status: stub

## Purpose

Concrete UI components implementing the catalog.

## Owns / does not own

Owns: components. Does not own: catalog metadata.

## May import / must not import

May import: spec-schema, tokens. Must not import: host, agentd libs (C-24). .dependency-cruiser.cjs is authoritative.

## Invariants

- MUST implement catalog ids exactly; fallbacks defined.

## Commands

- `pnpm --filter @hn/ui-catalog typecheck|test|lint`

## Tests

Vitest, colocated `src/**/*.test.ts`. Stub test asserts PACKAGE_NAME only.

## Read first

docs/architecture/09-generated-ui.md
