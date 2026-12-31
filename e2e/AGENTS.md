# @hn/e2e — End-to-end suites

Zone: dev · Workstream: WS11 · Active from: P3 · Status: first test

## Purpose

End-to-end suites of the whole product, and the scripted models that they need.

## Owns / does not own

Owns: e2e suites. Does not own: test doubles (testkit), the driver of the desktop window (`apps/desktop/src-tauri/tests`).

## May import / must not import

May import: testkit (C-24). .dependency-cruiser.cjs is authoritative.

## Invariants

- NO real PII in fixtures (C-28).
- Only a script or a recording plays the model here; a real model is never a merge gate (ADR-0026).

## Commands

- `pnpm --filter @hn/e2e typecheck|lint` · `bash e2e/plan-my-days.sh` (Linux, with the installed service)

## Tests

The scripts here are parts of tests: `apps/desktop/src-tauri/tests/path.rs` uses `src/plan-my-days.ts`.

## Read first

docs/architecture/14-testing-and-evals.md; ADR-0027
