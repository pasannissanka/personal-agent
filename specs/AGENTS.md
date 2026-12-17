# @hn/specs — Generated JSON Schema, fixtures and migrations for all specs

Zone: data · Workstream: WS01 · Active from: P1 · Status: stub

## Purpose

Generated JSON Schema, fixtures and migrations for all specs.

## Owns / does not own

Owns: dist/ (generated), fixtures/, migrations/, CHANGELOG.md. Does not own: schemas (packages/spec-schema).

## May import / must not import

May import: nothing. Consumed as @hn/specs/* (no relative imports into specs/). .dependency-cruiser.cjs is authoritative.

## Invariants

- dist/ is generated only; never hand-edit (C-18).
- User data migrates only via lenses (C-17).
- Spec changes bump version and CHANGELOG.md.

## Commands

- None yet (no code until P2).

## Tests

Vitest, colocated `src/**/*.test.ts`. Stub test asserts PACKAGE_NAME only.

## Read first

docs/architecture/11-contracts.md; ADR-0009
