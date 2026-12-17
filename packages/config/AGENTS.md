# @hn/config — Shared tsconfig zone presets and Vitest base config

Zone: dev · Workstream: WS00 · Active from: P0 · Status: stub

## Purpose

Shared tsconfig zone presets and Vitest base config.

## Owns / does not own

Owns: tsconfig/{base,lib,node,bun,client,worker}.json, vitest.ts. Biome config is at repo root.

## May import / must not import

May import: nothing. Presets enforce zone globals via lib/types (C-24). .dependency-cruiser.cjs is authoritative.

## Invariants

- lib.json has types [] so process/window/Bun do not typecheck in shared code (C-24).
- Keep to the TS 7-safe subset: no baseUrl, no node10 resolution, no outFile.

## Commands

- None yet (no code until P2).

## Tests

Vitest, colocated `src/**/*.test.ts`. Stub test asserts PACKAGE_NAME only.

## Read first

docs/architecture/12-repo-and-boundaries.md; ADR-0023
