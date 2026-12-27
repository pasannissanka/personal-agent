# @hn/spec-runtime — Pure evaluation of spec expressions and state transitions shared by host and client

Zone: shared · Workstream: WS01 · Active from: P1 · Status: reads and formats bound values

## Purpose

Pure evaluation of spec expressions and state transitions shared by host and client.

## Owns / does not own

Owns: runtime registry evaluators, reading query results through the pointers of a surface. Does not own: IO.

## May import / must not import

May import: spec-schema. Must not import: node:/bun:, react (C-24). .dependency-cruiser.cjs is authoritative.

## Invariants

- MUST be deterministic and side-effect free.
- Pointers find own values of parsed JSON only: `/__proto__`, `/rows/length` and getters are `missing` (C-15).
- A value has the data class of its query result, never one that the surface or the data claims (C-04).
- Nothing throws on data: what is not there or does not fit its format is `missing`.
- hostd and clients must write the same text. `formatValue` uses only what their engines agree on: figures, currency codes and one kind of space, no names of months. The caller passes the locale and the time zone.
- NEVER mint executable code at runtime (C-15).

## Commands

- `pnpm --filter @hn/spec-runtime typecheck|test|lint`

## Tests

Vitest, colocated `src/**/*.test.ts`. `bun test` must pass too: hostd runs on Bun, clients do not.

## Read first

docs/architecture/05-registry.md; ADR-0007, ADR-0028
