# @hn/log — Structured logger and Redacted<T>; zero dependencies

Zone: shared · Workstream: WS02 · Active from: P1 · Status: stub

## Purpose

Structured logger and Redacted<T>; zero dependencies.

## Owns / does not own

Owns: log shape, redaction. Does not own: sinks or export.

## May import / must not import

May import: nothing. Must not import: any package (C-24). .dependency-cruiser.cjs is authoritative.

## Invariants

- NEVER log user content or secrets (C-21, C-26).
- NO trace/telemetry export (C-20).

## Commands

- `pnpm --filter @hn/log typecheck|test|lint`

## Tests

Vitest, colocated `src/**/*.test.ts`. Stub test asserts PACKAGE_NAME only.

## Read first

docs/architecture/01-trust-zones-and-processes.md
