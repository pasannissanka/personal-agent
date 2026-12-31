# @hn/spec-runtime — Pure evaluation of spec expressions and state transitions shared by host and client

Zone: shared · Workstream: WS01 · Active from: P1 · Status: reads and formats bound values; checks and resolves surfaces; reads Proposals for `hn` and the app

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
- `lintSurface` and `resolveSurface` take the check of @hn/validate as `check`, because this package may import only spec-schema. Always pass `validateSurface`.
- `resolveSurface` gives a whole tree or findings, never half a screen; never log findings, which can hold names (C-26). Its limits on rows, text and size hold whatever the results are.
- A Button without all its arguments is `disabled` and carries none; its fallback cannot be pressed (C-13).
- `readProposal` leaves nothing out: what it has no words for, it gives as it is. `visible` writes invisible characters and those that change the direction of text as codes. Whoever shows a call uses both (C-13).
- Nothing throws on data: what is not there or does not fit its format is `missing`.
- hostd and clients must write the same text. `formatValue` uses only what their engines agree on: figures, currency codes and one kind of space, no names of months. The caller passes the locale and the time zone.
- NEVER mint executable code at runtime (C-15).

## Commands

- `pnpm --filter @hn/spec-runtime typecheck|test|lint`

## Tests

Vitest, colocated `src/**/*.test.ts`. `bun test` must pass too: hostd runs on Bun, clients do not.

## Read first

docs/architecture/05-registry.md; ADR-0007, ADR-0028
