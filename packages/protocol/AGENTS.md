# @hn/protocol — Wire protocol types and codecs between node, clients and relay

Zone: shared · Workstream: WS01 · Active from: P1 · Status: stub

## Purpose

Wire protocol types and codecs between node, clients and relay.

## Owns / does not own

Owns: message shapes. Does not own: transport.

## May import / must not import

May import: spec-schema. Must not import: node:/bun:, react (C-24). .dependency-cruiser.cjs is authoritative.

## Invariants

- MUST stay platform-neutral (C-24).
- Relay-visible fields carry no plaintext (C-23).

## Commands

- `pnpm --filter @hn/protocol typecheck|test|lint`

## Tests

Vitest, colocated `src/**/*.test.ts`. Stub test asserts PACKAGE_NAME only.

## Read first

docs/architecture/10-transport-and-sync.md; ADR-0011
