# @hn/tool-spec-lint — Lints spec fixtures and packs against the contract rules

Zone: dev · Workstream: WS01 · Active from: P1 · Status: stub

## Purpose

Lints spec fixtures and packs against the contract rules.

## Owns / does not own

Owns: this CLI. Does not own: the inputs it checks.

## May import / must not import

May import: specs (C-24). .dependency-cruiser.cjs is authoritative.

## Invariants

- MUST be deterministic and exit non-zero on violation.

## Commands

- `pnpm --filter @hn/tool-spec-lint typecheck|test|lint`

## Tests

Vitest, colocated `src/**/*.test.ts`. Stub test asserts PACKAGE_NAME only.

## Read first

docs/architecture/12-repo-and-boundaries.md
