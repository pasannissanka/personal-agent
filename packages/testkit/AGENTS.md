# @hn/testkit — Fakes, fixtures and cassette helpers for tests

Zone: dev · Workstream: WS11 · Active from: P0 · Status: FakeClock, seeded factories, personas, fixture readers, FakeHost and FakeAgent (IPC cassettes), boundary probe, model stand-in, program runners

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
- `FakeHost` and `FakeAgent` add no behaviour of their own: what they send comes from the cassette. Call `finish()` at the end of every replay.
- `serveModel()` plays llama-server on 127.0.0.1 from a script. `launchUnjailed()` starts agentd from its source with only `HN_DEV_UNJAILED=1` set: for tests of the host's own logic, never for a claim about the sandbox (C-07).
- `boundary-probe-child.ts` runs inside a jail: Node built-ins only at run time (`import type` is fine), and it never prints what it read or an error text.
- A boundary test accepts only the verdict `blocked`. `unproven` (the control missed the target, the error is no denial, or the probe crashed) is a failure.
- Known dev-only package cycle: testkit depends on spec-schema, whose tests devDepend on testkit for fixture reads. Turbo only warns because no task uses `^` dependencies; adding one needs this cycle broken first.

## Commands

- `pnpm --filter @hn/testkit typecheck|test|lint`

## Tests

Vitest, colocated `src/**/*.test.ts`: clock, rng and ULID, personas (C-28), factory validity and determinism, fixture readers, cassette replay, boundary probe (spawns Node without a jail; WS03-P1-07 runs it in the real one).

## Read first

docs/architecture/14-testing-and-evals.md; ADR-0026
