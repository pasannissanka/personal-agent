# @hn/testkit — Fakes, fixtures and cassette helpers for tests

Zone: dev · Workstream: WS11 · Active from: P0 · Status: skeleton (FakeClock, seeded factories, personas, fixture readers)

## Purpose

Fakes, fixtures and cassette helpers for tests.

## Owns / does not own

Owns: test doubles. Does not own: product code.

## May import / must not import

May import: spec-schema, validate, protocol, llm, specs. Production code must not import it (C-24). .dependency-cruiser.cjs is authoritative.

## Invariants

- NO real PII in fixtures or cassettes (C-28). `PERSONAS` are the only people: reserved e-mail domains, 555-01xx phones.
- Deterministic: no wall clock (`FakeClock`), no `Math.random` (`createRng(seed)`); the same seed gives byte-identical data.
- Factories (`makeEntity`, `makeDataset`) validate every row against its `@hn/spec-schema` entity schema; overrides are re-validated.
- Known dev-only package cycle: testkit depends on spec-schema, whose tests devDepend on testkit for fixture reads. Turbo only warns because no task uses `^` dependencies; adding one needs this cycle broken first.

## Commands

- `pnpm --filter @hn/testkit typecheck|test|lint`

## Tests

Vitest, colocated `src/**/*.test.ts`: clock, rng and ULID, personas (C-28), factory validity and determinism, fixture readers.

## Read first

docs/architecture/14-testing-and-evals.md; ADR-0026
