# @hn/e2e — End-to-end suites (Android reference packs, device flows)

Zone: dev · Workstream: WS11 · Active from: P3 · Status: stub

## Purpose

End-to-end suites (Android reference packs, device flows). README-only until P3.

## Owns / does not own

Owns: e2e suites. Does not own: test doubles (testkit).

## May import / must not import

May import: testkit (C-24). .dependency-cruiser.cjs is authoritative.

## Invariants

- NO real PII in fixtures (C-28).

## Commands

- None yet (no code until P2).

## Tests

Vitest, colocated `src/**/*.test.ts`. Stub test asserts PACKAGE_NAME only.

## Read first

docs/architecture/14-testing-and-evals.md; ADR-0027
