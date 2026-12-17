# @hn/desktop — Tauri desktop wrapper (client of the node, not the node)

Zone: client · Workstream: WS10 · Active from: P2 · Status: stub

## Purpose

Tauri desktop wrapper (client of the node, not the node). No code yet.

## Owns / does not own

Owns: Tauri shell and packaging (src-tauri arrives in P2). Does not own: UI (apps/client) or node services.

## May import / must not import

May import: nothing (scripts only; no @hn imports). Must not import: any workspace package (C-24). .dependency-cruiser.cjs is authoritative.

## Invariants

- src-tauri joins the Cargo workspace only in P2 (needs webkit deps).
- Updater MUST require signed versions, tauri-plugin-updater >= 2.12.0 (C-22).

## Commands

- None yet (no code until P2).

## Tests

Vitest, colocated `src/**/*.test.ts`. Stub test asserts PACKAGE_NAME only.

## Read first

docs/architecture/13-deployment.md; ADR-0011, ADR-0024
