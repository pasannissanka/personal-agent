# @hn/tokens — Design tokens

Zone: client · Workstream: WS07 · Active from: P1 · Status: v0 (colour, type, spacing, corners and sizes for light and dark)

## Purpose

Design tokens.

## Owns / does not own

Owns: tokens. Does not own: components.

## May import / must not import

May import: nothing (C-24). .dependency-cruiser.cjs is authoritative.

## Invariants

- MUST stay dependency-free.
- Every `text` colour is AA on every `surface`, and each `onFill` on its `fill`; `src/contrast.test.ts` fails otherwise.

## Commands

- `pnpm --filter @hn/tokens typecheck|test|lint`

## Tests

Vitest, colocated `src/**/*.test.ts`.

## Read first

docs/architecture/09-generated-ui.md
