# @hn/spec-renderer — Renders surface/1 specs via the UI catalog

Zone: client · Workstream: WS07 · Active from: P3 · Status: draws resolved surfaces with the first 10 components

## Purpose

Renders surface/1 specs via the UI catalog.

## Owns / does not own

Owns: renderer. Does not own: catalog metadata (spec-schema) or tokens.

## May import / must not import

May import: spec-schema, spec-runtime, ui-catalog. Must not import: host, agentd libs (C-24). .dependency-cruiser.cjs is authoritative.

## Invariants

- Render data only; no code execution, no WebView (C-15). Data is drawn as plain text: HTML, a link or Markdown in a record stays text (C-29).
- `SurfaceView` takes what `resolveSurface` gives, never a surface that was not checked.
- A press gives the command's id and arguments to `onCommand`; the renderer runs nothing. The label never stands for the action or its risk (C-13).
- A component that fails becomes a short notice, and the rest stays. React prints a caught error to the console by default: an app sets `onCaughtError` of its root, because the error can hold user content (C-26).

## Commands

- `pnpm --filter @hn/spec-renderer typecheck|test|lint`

## Tests

Vitest, colocated `src/**/*.test.ts`. `src/__snapshots__` holds the fixture surfaces as HTML, light and dark. Regenerate with `pnpm --filter @hn/spec-renderer test -u`, never by hand, and explain the change in the PR.

## Read first

docs/architecture/09-generated-ui.md; ADR-0010
