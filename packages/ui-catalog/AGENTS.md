# @hn/ui-catalog — Concrete UI components implementing the catalog

Zone: client · Workstream: WS07 · Active from: P3 · Status: the first 10 components of `UI_CATALOG`

## Purpose

Concrete UI components implementing the catalog.

## Owns / does not own

Owns: components. Does not own: catalog metadata.

## May import / must not import

May import: spec-schema, tokens. Must not import: host, agentd libs (C-24). .dependency-cruiser.cjs is authoritative.

## Invariants

- MUST implement catalog ids exactly (`COMPONENTS`); fallbacks are data in spec-schema.
- Colours, sizes and distances come only from @hn/tokens; a test reads the source and the drawing.
- Text stands on a `surface` with a `text` colour, or on a `fill` with the `onFill` of the same name, so it is AA.
- All text is plain text: no HTML, no links, no Markdown (C-15).
- A Button calls `onPress` and knows no command (C-13).
- Each component has a role and a name for screen readers, but Stack, which only places. A list takes its name from the Section or Card around it.
- Words that a component adds itself come from `Words`, so they can be translated.
- React, React Native and react-native-web have the versions of the Expo SDK in the pnpm catalog. Change them only with the SDK.

## Commands

- `pnpm --filter @hn/ui-catalog typecheck|test|lint`

## Tests

Vitest with react-native-web and happy-dom, colocated `src/**/*.test.{ts,tsx}`: what the web and the desktop draw, not a phone ([ADR-0027](../../docs/adr/README.md#adr-0027)). `vocabulary.test.ts` keeps the intents of the catalog and the names of the tokens the same.

## Read first

docs/architecture/09-generated-ui.md
