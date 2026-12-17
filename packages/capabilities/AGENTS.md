# @hn/capabilities — Device capability adapters (camera, notifications, etc

Zone: client · Workstream: WS08 · Active from: P3 · Status: stub

## Purpose

Device capability adapters (camera, notifications, etc.) behind typed interfaces.

## Owns / does not own

Owns: adapters. Does not own: permission policy (host).

## May import / must not import

May import: spec-schema (C-24). .dependency-cruiser.cjs is authoritative.

## Invariants

- Device data tagged with data class; local_only never leaves the node (C-04).

## Commands

- `pnpm --filter @hn/capabilities typecheck|test|lint`

## Tests

Vitest, colocated `src/**/*.test.ts`. Stub test asserts PACKAGE_NAME only.

## Read first

docs/architecture/04-tools-permissions-hooks.md
