# @hn/desktop — Tauri desktop wrapper (client of the node, not the node)

Zone: client · Workstream: WS10 · Active from: P2 · Status: node bundle, unsigned installers; the app has a tray, a menu and the page of apps/client with a bridge to hostd, and controls hostd

## Purpose

Tauri desktop wrapper (client of the node, not the node), and the build of the node bundle.

## Owns / does not own

Owns: Tauri shell (`src-tauri/`, crate `hn-desktop`) and packaging (`bundle/`, `installer/`). Does not own: UI (apps/client) or node services.

## May import / must not import

May import: `@hn/testkit` in tests and the `@hn/config` presets. The crate `hn-desktop` uses `hn-specs`. Must not import: any other workspace package or crate (C-24). .dependency-cruiser.cjs is authoritative.

## Invariants

- Tauri comes only with the feature `app`, so `cargo check --workspace` needs no WebKitGTK. CI job `desktop` builds with it.
- Pages come from the web export of `apps/client` only (`pnpm --filter @hn/client build` first): its one script file, no inline script, no `unsafe-*`, no remote address, no network in the web view (C-03, C-15). `tests/config.rs` checks the rules and the files, `tests/page.rs` the real web view.
- The main window has two commands, `hostd` and `open_setup`; the window for the setup has one, `setup` (ADR-0055); each window has a capability of its own. `src-tauri/src/hostd/bridge.rs` and `setup.rs` hold the lists of requests that pass. A provider's key passes only through `setup`. hostd's key, the endpoint and paths never reach a page (C-21). `src-tauri/src/hostd` is the only way to hostd. It reads the key first, sends only `hello` until hostd has shown it, and opens nothing but the socket or the pipe of the data directory (ADR-0046, C-03; `clippy.toml` refuses other sockets).
- The app is never the parent of hostd: it starts it through the service (`service/`) and stops only what the menu names. `menu.rs` decides what the menu says and has no Tauri in it. The menu approves nothing (C-13). Every action of the app is a menu item of the tray. The log holds codes only (C-26).
- `bundle/` and `installer/` are TypeScript without processes, apart from their tests (C-06): what starts a program is in `build.sh`.
- A bundle folder is renamed to its version only when it is complete, and every shipped part has a licence text (ADR-0054).
- An installer adds a version and switches nothing; it refuses an older one, keeps all data, and calls itself an unsigned test build (ADR-0054). `service/` starts hostd. On Linux everything it installs belongs to root, because the AppArmor profile trusts the path (C-07). On Windows the starter (crate `hn-starter`) holds hostd and its children in a job object, so nothing outlives it (C-06).
- A new native library, or a new version of one, changes `bundle/licences/native.json`.
- `src/update` is the app's only way to the internet. It takes only a signed, newer version (`requireSignedVersion`, tauri-plugin-updater >= 2.12.0), over https, after the user's click, and is off until there is a real key (C-22). `is_on` lists the settings that it may have.

## Commands

- `pnpm --filter @hn/desktop bundle|installer|test|typecheck`
- `cargo run -p hn-desktop --features app`

## Tests

`bun test bundle installer service`. `HN_BUNDLE` names a built bundle, and turns on the tests that start it. `HN_SERVICE_TEST=1` tests the installed systemd unit or Windows task, as the `jail` CI job does; on Windows it makes users, so only on a machine to throw away. The same holds for `HN_INSTALLERS`, a folder with two installers. The app: `dbus-run-session -- xvfb-run cargo test -p hn-desktop --features app`. The client with the real hostd: `HN_HOSTD=<path> cargo test -p hn-desktop --test hostd -- --ignored`.

## Read first

docs/architecture/13-deployment.md; ADR-0046, ADR-0054, ADR-0011, ADR-0024
