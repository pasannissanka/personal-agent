# @hn/log — Structured logger and Redacted<T>; zero dependencies

Zone: shared · Workstream: WS02 · Active from: P1 · Status: active

## Purpose

Structured logger and Redacted<T>; zero dependencies.

## Owns / does not own

Owns: log shape, field allowlist, redaction. Does not own: sinks (the process passes one in) or export.

## May import / must not import

May import: nothing. Must not import: any package (C-24). .dependency-cruiser.cjs is authoritative.

## Invariants

- NEVER log user content or secrets (C-21, C-26). Events and error codes are literals; never cast or interpolate a value into `LogCode`.
- MUST: a new field gets an exact shape in `SHAPES` that free text cannot fit. No free-text field, ever.
- MUST: a bad field is dropped and counted (`dropped`), never named or thrown on.
- NO trace/telemetry export (C-20).

## Commands

- `pnpm --filter @hn/log typecheck|test|lint`

## Tests

Vitest, colocated `src/**/*.test.ts`. The C-21 and C-26 canary tests are named in CONSTRAINTS.md; keep their titles.

## Read first

docs/architecture/01-trust-zones-and-processes.md · docs/dev/conventions.md (Logging)
