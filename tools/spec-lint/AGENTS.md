# @hn/tool-spec-lint — Lints spec fixtures and packs against the contract rules

Zone: dev · Workstream: WS01 · Active from: P0 · Status: v0 (runs in `pnpm specs:check`)

## Purpose

Lints spec fixtures and packs against the contract rules.

## Owns / does not own

Owns: this CLI. Does not own: the inputs it checks.

## May import / must not import

May import: specs (C-24). .dependency-cruiser.cjs is authoritative.

## Invariants

- MUST be deterministic and exit non-zero on violation.
- Reads files only (`specs/dist`, `specs/fixtures`); never imports `@hn/spec-schema`.
- Rules: `data-class` (C-04), `fixture-spec`, `fixture-layout`, `fixture-json`, `expect-pair`, `synthetic-pii` (C-28).

## Commands

- `pnpm --filter @hn/tool-spec-lint spec-lint` (also run by `pnpm specs:check`)
- `pnpm --filter @hn/tool-spec-lint typecheck|test|lint`

## Tests

Vitest, colocated `src/**/*.test.ts`: a temp tree per rule, and the real repository lints clean.

## Read first

docs/architecture/12-repo-and-boundaries.md
