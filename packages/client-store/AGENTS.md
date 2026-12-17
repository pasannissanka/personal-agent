# @hn/client-store — Client state: server-state cache, outbox (ULID + HLC), offline slices

Zone: client · Workstream: WS08 · Active from: P3 · Status: stub

## Purpose

Client state: server-state cache, outbox (ULID + HLC), offline slices.

## Owns / does not own

Owns: client state. Does not own: transport.

## May import / must not import

May import: spec-schema, spec-runtime, protocol (C-24). .dependency-cruiser.cjs is authoritative.

## Invariants

- Single-leader sync; client writes go via outbox (ADR-0012).

## Commands

- `pnpm --filter @hn/client-store typecheck|test|lint`

## Tests

Vitest, colocated `src/**/*.test.ts`. Stub test asserts PACKAGE_NAME only.

## Read first

docs/architecture/10-transport-and-sync.md; ADR-0012
