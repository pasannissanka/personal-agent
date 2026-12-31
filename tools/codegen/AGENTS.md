# @hn/tool-codegen — Generates specs/dist JSON Schema and committed Rust types (typify) into crates/hn-specs/src/generated

Zone: dev · Workstream: WS01 · Active from: P0 · Status: JSON Schema emit and Rust typify (`rust/`, crate `hn-specs-gen`), core pack to registry JSON live

## Purpose

Generates specs/dist JSON Schema and committed Rust types (typify) into crates/hn-specs/src/generated, and `packs/core` as registry JSON for the host.

## Owns / does not own

Owns: this CLI. Does not own: the inputs it checks.

## May import / must not import

May import: spec-schema, specs, pack-format, pack-core, and validate and spec-runtime to check the core pack (C-24, ADR-0056). .dependency-cruiser.cjs is authoritative.

## Invariants

- specs/dist is generated only (C-18).
- The host has no pack parser, so the core pack reaches it only as `apps/host/src/registry/core-pack.json`, written here (C-30, ADR-0016).
- A query or surface of the core pack that hostd would refuse fails here (ADR-0056).
- Rust output committed; no build.rs (ADR-0009).

## Commands

- `pnpm specs:gen` writes specs/dist, then runs `cargo run -p hn-specs-gen` to write crates/hn-specs/src/generated, and writes `apps/host/src/registry/core-pack.json`; runs on Bun; `--check` reports drift without writing
- `pnpm --filter @hn/tool-codegen typecheck|test|lint`

## Tests

Vitest, colocated `src/**/*.test.ts`: rendering, determinism, drift detection, and a git fixture proving `specs:check` fails on a hand-edited or stale file (C-18).

## Read first

docs/architecture/11-contracts.md; ADR-0009
