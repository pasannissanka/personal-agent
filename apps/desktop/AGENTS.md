# @hn/desktop — Tauri desktop wrapper (client of the node, not the node)

Zone: client · Workstream: WS10 · Active from: P2 · Status: node bundle; the app has a tray, a menu and a local page

## Purpose

Tauri desktop wrapper (client of the node, not the node), and the build of the node bundle.

## Owns / does not own

Owns: Tauri shell (`src-tauri/`, crate `hn-desktop`) and packaging (`bundle/`). Does not own: UI (apps/client) or node services.

## May import / must not import

May import: `@hn/testkit` in tests and the `@hn/config` presets. Must not import: any other workspace package (C-24). .dependency-cruiser.cjs is authoritative.

## Invariants

- Tauri comes only with the feature `app`, so `cargo check --workspace` needs no WebKitGTK. CI job `desktop` builds with it.
- Pages come from `src-tauri/page` only: no remote address, no script, no capability, no command (C-15). `tests/config.rs` checks it.
- Every action of the app is a menu item of the tray. The log holds codes only (C-26).
- `bundle/` is TypeScript without processes, apart from its tests (C-06): what starts a program is in `build.sh`.
- A bundle folder is renamed to its version only when it is complete, and every shipped part has a licence text (ADR-0054).
- `service/linux/` starts hostd with systemd. Everything it installs belongs to root, because the AppArmor profile trusts the path (C-07).
- `service/windows/` starts hostd with a task at the logon. The starter (crate `hn-starter`) holds hostd and its children in a job object, so nothing outlives it (C-06).
- A new native library, or a new version of one, changes `bundle/licences/native.json`.
- Updater MUST require signed versions, tauri-plugin-updater >= 2.12.0 (C-22).

## Commands

- `pnpm --filter @hn/desktop bundle|test|typecheck`
- `cargo run -p hn-desktop --features app`

## Tests

`bun test bundle service`. `HN_BUNDLE` names a built bundle, and turns on the tests that start it. `HN_SERVICE_TEST=1` tests the installed systemd unit or Windows task, as the `jail` CI job does; on Windows it makes users, so only on a machine to throw away. The app: `dbus-run-session -- xvfb-run cargo test -p hn-desktop --features app`.

## Read first

docs/architecture/13-deployment.md; ADR-0054, ADR-0011, ADR-0024
