# @hn/llm — Model provider abstraction (OpenAI Agents SDK behind it), tiers and routing, recorded-response provider

Zone: runtime · Workstream: WS04 · Active from: P1 · Status: stub

## Purpose

Model provider abstraction (OpenAI Agents SDK behind it), tiers and routing, recorded-response provider.

## Owns / does not own

Owns: llm transport. Does not own: routing config (host-owned).

## May import / must not import

May import: spec-schema, log. Must not import: other @hn packages (C-24). .dependency-cruiser.cjs is authoritative.

## Invariants

- Code uses model tiers, never model IDs (C-27).
- Network only through src/transport (C-03).

## Commands

- `pnpm --filter @hn/llm typecheck|test|lint`

## Tests

Vitest, colocated `src/**/*.test.ts`. Stub test asserts PACKAGE_NAME only.

## Read first

docs/architecture/02-harness.md; ADR-0005, ADR-0025
