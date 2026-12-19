# @hn/tool-codegen — Generates specs/dist JSON Schema and committed Rust types (typify) into crates/hn-specs/src/generated

Zone: dev · Workstream: WS01 · Active from: P0 · Status: JSON Schema emit and Rust typify (`rust/`, crate `hn-specs-gen`) live

## Purpose

Generates specs/dist JSON Schema and committed Rust types (typify) into crates/hn-specs/src/generated.

## Owns / does not own

Owns: this CLI. Does not own: the inputs it checks.

## May import / must not import

May import: spec-schema, specs (C-24). .dependency-cruiser.cjs is authoritative.

## Invariants

- specs/dist is generated only (C-18).
- Rust output committed; no build.rs (ADR-0009).

## Commands

- `pnpm specs:gen` writes specs/dist, then runs `cargo run -p hn-specs-gen` to write crates/hn-specs/src/generated; `--check` reports drift in both without writing
- `pnpm --filter @hn/tool-codegen typecheck|test|lint`

## Tests

Vitest, colocated `src/**/*.test.ts`: rendering, determinism, drift detection, and a git fixture proving `specs:check` fails on a hand-edited or stale file (C-18).

## Read first

docs/architecture/11-contracts.md; ADR-0009
