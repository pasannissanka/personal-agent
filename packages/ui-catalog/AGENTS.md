# @hn/ui-catalog — Concrete UI components implementing the catalog

Zone: client · Workstream: WS07 · Active from: P3 · Status: stub; the first 10 entries are data in spec-schema (`UI_CATALOG`)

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

Vitest, colocated `src/**/*.test.ts`. `vocabulary.test.ts` keeps the intents of the catalog and the names of the tokens the same.

## Read first

docs/architecture/09-generated-ui.md
