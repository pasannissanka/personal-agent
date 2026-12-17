# @hn/tokens — Design tokens

Zone: client · Workstream: WS07 · Active from: P3 · Status: stub

## Purpose

Design tokens.

## Owns / does not own

Owns: tokens. Does not own: components.

## May import / must not import

May import: nothing (C-24). .dependency-cruiser.cjs is authoritative.

## Invariants

- MUST stay dependency-free.

## Commands

- `pnpm --filter @hn/tokens typecheck|test|lint`

## Tests

Vitest, colocated `src/**/*.test.ts`. Stub test asserts PACKAGE_NAME only.

## Read first

docs/architecture/09-generated-ui.md
