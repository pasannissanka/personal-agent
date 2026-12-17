# @hn/client — The Home Node mobile/web client shell

Zone: client · Workstream: WS08 · Active from: P3 · Status: stub

## Purpose

The Home Node mobile/web client shell. Stub is plain TS; Expo arrives in P3.

## Owns / does not own

Owns: navigation shell, device wiring. Does not own: rendering logic (spec-renderer), state (client-store), tokens.

## May import / must not import

May import: spec-renderer, ui-catalog, tokens, widgets, client-store, capabilities, protocol, spec-runtime, validate, spec-schema. Must not import: host, harness-core, llm, pack-format, testkit (C-24). .dependency-cruiser.cjs is authoritative.

## Invariants

- NEVER talk to anything but the node (or relay, blind) (C-23).
- NEVER execute downloaded code; render surface/1 data only (C-15).

## Commands

- `pnpm --filter @hn/client typecheck|test|lint`

## Tests

Vitest, colocated `src/**/*.test.ts`. Stub test asserts PACKAGE_NAME only.

## Read first

docs/architecture/09-generated-ui.md, 10; ADR-0010
