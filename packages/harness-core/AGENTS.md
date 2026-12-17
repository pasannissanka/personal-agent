# @hn/harness-core — Harness runtime library: loop, context, tool-name grammar, subagents, hook event emission

Zone: runtime · Workstream: WS04 · Active from: P1 · Status: stub

## Purpose

Harness runtime library: loop, context, tool-name grammar, subagents, hook event emission.

## Owns / does not own

Owns: runtime logic used by agentd and evals. Does not own: policy enforcement (host kernel).

## May import / must not import

May import: spec-schema, validate, llm, log. Must not import: protocol, bun:sqlite, keychain, child_process (C-01, C-24). .dependency-cruiser.cjs is authoritative.

## Invariants

- NEVER enforce policy here; hooks only emit events (C-12).
- Subagents flat; maxSpawnDepth=1 (C-11).
- Untrusted text enters context via fenceUntrusted only (C-29).

## Commands

- `pnpm --filter @hn/harness-core typecheck|test|lint`

## Tests

Vitest, colocated `src/**/*.test.ts`. Stub test asserts PACKAGE_NAME only.

## Read first

docs/architecture/02-harness.md, 03, 04; ADR-0001, ADR-0014
