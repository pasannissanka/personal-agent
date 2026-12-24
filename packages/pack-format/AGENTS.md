# @hn/pack-format — Pure pack codec (Claude Code plugin layout); no I/O

Zone: runtime · Workstream: WS05 · Active from: P1 · Status: v0

## Purpose

Pure pack codec (Claude Code plugin layout); no I/O.

## Owns / does not own

Owns: parse/serialize of pack files, compile to registry objects. Does not own: reading disk, running in the host, the body
spec of each registry kind.

## May import / must not import

May import: spec-schema, yaml. Must not import: any node:/bun: module (C-30, C-24). .dependency-cruiser.cjs is authoritative.

## Invariants

- MUST be a pure codec; the caller does I/O.
- NEVER used by the host (C-05, C-30).
- MUST treat every file as untrusted: no YAML aliases or unknown tags, no content in an error message (C-26).
- The text that is hashed MUST stay the same as the host's `canonicalJson` (ADR-0038).

## Commands

- `pnpm --filter @hn/pack-format typecheck|test|lint`

## Tests

Vitest, colocated `src/**/*.test.ts`. They read files through `@hn/testkit`. `@hn/pack-core` is a dev dependency only so that a change there runs these tests.

## Read first

docs/architecture/05-registry.md; ADR-0016
