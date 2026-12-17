# @hn/widgets — Widget templates for Home surfaces

Zone: client · Workstream: WS07 · Active from: P3 · Status: stub

## Purpose

Widget templates for Home surfaces.

## Owns / does not own

Owns: widget templates. Does not own: renderer.

## May import / must not import

May import: spec-schema, tokens (C-24). .dependency-cruiser.cjs is authoritative.

## Invariants

- Templates are data, never code (C-15).

## Commands

- `pnpm --filter @hn/widgets typecheck|test|lint`

## Tests

Vitest, colocated `src/**/*.test.ts`. Stub test asserts PACKAGE_NAME only.

## Read first

docs/architecture/09-generated-ui.md
