# @hn/client — The Home Node mobile/web client shell

Zone: client · Workstream: WS08 · Active from: P3 · Status: web export for the desktop window, no phone build

## Purpose

The one Expo app for the desktop window, the web and the phones. Now only its web export, which `apps/desktop` builds in.

## Owns / does not own

Owns: navigation shell, device wiring. Does not own: rendering logic (spec-renderer), state (client-store), tokens.

## May import / must not import

May import: spec-renderer, ui-catalog, tokens, widgets, client-store, capabilities, protocol, spec-runtime, validate, spec-schema. Must not import: host, harness-core, llm, pack-format, testkit (C-24). .dependency-cruiser.cjs is authoritative.

## Invariants

- NEVER talk to anything but the node (or relay, blind) (C-23).
- `src/bridge.ts` is the only way to the node in the desktop window. A new request also needs the list in `apps/desktop/src-tauri/src/hostd/bridge.rs`. Only the page of `src/setup/`, in a window of its own, changes the setup; a provider's key is in no state, store or text there (C-21, ADR-0055).
- Only the user's typing and pasting fills a field, and only Enter or a press sends it: it goes to hostd as `typed` (C-19). Text of a model is shown with `plain()` and never as markup (C-29).
- What waits for a yes or no comes from hostd's `approval.list` and never from a surface. A call is shown whole, through `proposalOf` and `visible` of spec-runtime, and one press decides one call (C-13). A note is shown whole too before the user promotes or discards it, one at a time (C-19). The same goes for deleting a conversation, and the page never calls it erased. What hostd kept from a model is said on the screen and goes into no request (C-04).
- NEVER execute downloaded code; render surface/1 data only (C-15), through `resolveSurface` with `validateSurface`, and nothing of a surface that fails. Today writes nothing.
- One script file, no inline script or style, and no address outside: the window refuses them (C-15). `apps/desktop/src-tauri/tests/{config,page}.rs` check it. The files of `public/` go into the export as they are.
- Colours and sizes come from `@hn/tokens`, and every control has a role, a name and a visible focus.
- `build.sh` is the only way to build: it turns off Expo's telemetry and `.env` files (C-20, C-21).
- The code imports nothing from `expo`, which is only the build tool here. A new package needs a licence text (`apps/desktop/bundle/licences.ts`).

## Commands

- `pnpm --filter @hn/client build|typecheck|test|lint`

## Tests

Vitest with react-native-web and happy-dom, colocated `src/**/*.test.{ts,tsx}`. The layout in the real web views: `apps/desktop/src-tauri/tests/page.rs`.

## Read first

docs/architecture/09-generated-ui.md, 10; ADR-0010
