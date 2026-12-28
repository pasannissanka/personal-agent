# @hn/desktop — Tauri desktop wrapper (client of the node, not the node)

Zone: client · Workstream: WS10 · Active from: P2 · Status: node bundle; the app is a stub

## Purpose

Tauri desktop wrapper (client of the node, not the node; no code yet), and the build of the node bundle.

## Owns / does not own

Owns: Tauri shell (src-tauri arrives in P2) and packaging (`bundle/`). Does not own: UI (apps/client) or node services.

## May import / must not import

May import: `@hn/testkit` in tests and the `@hn/config` presets. Must not import: any other workspace package (C-24). .dependency-cruiser.cjs is authoritative.

## Invariants

- src-tauri joins the Cargo workspace only in P2 (needs webkit deps).
- `bundle/` is TypeScript without processes, apart from its tests (C-06): what starts a program is in `build.sh`.
- A bundle folder is renamed to its version only when it is complete, and every shipped part has a licence text (ADR-0054).
- A new native library, or a new version of one, changes `bundle/licences/native.json`.
- Updater MUST require signed versions, tauri-plugin-updater >= 2.12.0 (C-22).

## Commands

- `pnpm --filter @hn/desktop bundle|test|typecheck`

## Tests

`bun test bundle`. `HN_BUNDLE` names a built bundle, and turns on the tests that start it.

## Read first

docs/architecture/13-deployment.md; ADR-0054, ADR-0011, ADR-0024
