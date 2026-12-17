# @hn/spec-renderer — Renders surface/1 specs via the UI catalog

Zone: client · Workstream: WS07 · Active from: P3 · Status: stub

## Purpose

Renders surface/1 specs via the UI catalog.

## Owns / does not own

Owns: renderer. Does not own: catalog metadata (spec-schema) or tokens.

## May import / must not import

May import: spec-schema, spec-runtime, ui-catalog. Must not import: host, agentd libs (C-24). .dependency-cruiser.cjs is authoritative.

## Invariants

- Render data only; no code execution, no WebView (C-15).

## Commands

- `pnpm --filter @hn/spec-renderer typecheck|test|lint`

## Tests

Vitest, colocated `src/**/*.test.ts`. Stub test asserts PACKAGE_NAME only.

## Read first

docs/architecture/09-generated-ui.md; ADR-0010
