# @hn/testkit — Fakes, fixtures and cassette helpers for tests

Zone: dev · Workstream: WS11 · Active from: P1 · Status: stub

## Purpose

Fakes, fixtures and cassette helpers for tests.

## Owns / does not own

Owns: test doubles. Does not own: product code.

## May import / must not import

May import: spec-schema, validate, protocol, llm, specs. Production code must not import it (C-24). .dependency-cruiser.cjs is authoritative.

## Invariants

- NO real PII in fixtures or cassettes (C-28).

## Commands

- `pnpm --filter @hn/testkit typecheck|test|lint`

## Tests

Vitest, colocated `src/**/*.test.ts`. Stub test asserts PACKAGE_NAME only.

## Read first

docs/architecture/14-testing-and-evals.md; ADR-0026
