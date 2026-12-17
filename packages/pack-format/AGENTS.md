# @hn/pack-format — Pure pack codec (Claude Code plugin layout); no I/O

Zone: runtime · Workstream: WS05 · Active from: P1 · Status: stub

## Purpose

Pure pack codec (Claude Code plugin layout); no I/O.

## Owns / does not own

Owns: parse/serialize of pack files. Does not own: reading disk or running in the host.

## May import / must not import

May import: spec-schema. Must not import: any node:/bun: module (C-30, C-24). .dependency-cruiser.cjs is authoritative.

## Invariants

- MUST be a pure codec; the caller does I/O.
- NEVER used by the host (C-05, C-30).

## Commands

- `pnpm --filter @hn/pack-format typecheck|test|lint`

## Tests

Vitest, colocated `src/**/*.test.ts`. Stub test asserts PACKAGE_NAME only.

## Read first

docs/architecture/05-registry.md; ADR-0016
