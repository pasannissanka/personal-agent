# @hn/relay — Blind relay worker: forwards Noise IK ciphertext between clients and the node

Zone: edge · Workstream: WS09 · Active from: P2 · Status: stub

## Purpose

Blind relay worker: forwards Noise IK ciphertext between clients and the node.

## Owns / does not own

Owns: rendezvous and forwarding. Does not own: keys, plaintext, user data.

## May import / must not import

May import: protocol, spec-schema. Must not import: any other package (C-24). .dependency-cruiser.cjs is authoritative.

## Invariants

- MUST stay blind: never see plaintext or hold keys (C-23).
- NEVER log user content (C-26).

## Commands

- `pnpm --filter @hn/relay typecheck|test|lint`

## Tests

Vitest, colocated `src/**/*.test.ts`. Stub test asserts PACKAGE_NAME only.

## Read first

docs/architecture/10-transport-and-sync.md; ADR-0011
