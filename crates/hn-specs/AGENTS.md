# hn-specs — generated Rust spec types
Zone: data · Workstream: WS01 · Active from: P1 · Status: stub

## Purpose
Committed typify output from tools/codegen; the Rust view of the specs contract.

## Owns / does not own
Owns: generated Rust spec types. Does not own: schemas (packages/spec-schema).

## May import / must not import
May depend on: serde, serde_json (added when codegen lands). deny.toml is authoritative (C-25).

## Invariants
- MUST NOT hand-edit src/generated (C-18).
- No build.rs; `specs:check` diffs generated output.

## Commands
- `cargo check -p hn-specs` / `cargo test -p hn-specs`

## Tests
Unit tests in-crate (`#[cfg(test)]`); stub has a smoke test.

## Read first
docs/architecture/11-contracts.md; ADR-0004, ADR-0009
