# @hn/spec-runtime — Pure evaluation of spec expressions and state transitions shared by host and client

Zone: shared · Workstream: WS01 · Active from: P1 · Status: stub

## Purpose

Pure evaluation of spec expressions and state transitions shared by host and client.

## Owns / does not own

Owns: runtime registry evaluators. Does not own: IO.

## May import / must not import

May import: spec-schema. Must not import: node:/bun:, react (C-24). .dependency-cruiser.cjs is authoritative.

## Invariants

- MUST be deterministic and side-effect free.
- NEVER mint executable code at runtime (C-15).

## Commands

- `pnpm --filter @hn/spec-runtime typecheck|test|lint`

## Tests

Vitest, colocated `src/**/*.test.ts`. Stub test asserts PACKAGE_NAME only.

## Read first

docs/architecture/05-registry.md; ADR-0007, ADR-0028
