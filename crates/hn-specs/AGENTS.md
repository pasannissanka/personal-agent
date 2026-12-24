# hn-specs — generated Rust spec types
Zone: data · Workstream: WS01 · Active from: P0 · Status: v0 (typify output for every spec in specs/dist)

## Purpose
Committed typify output from tools/codegen; the Rust view of the specs contract.

## Owns / does not own
Owns: generated Rust spec types. Does not own: schemas (packages/spec-schema).

## May import / must not import
May depend on: the runtime crates typify output references (serde, serde_json, regress, json-serde). deny.toml is authoritative (C-25).

## Invariants
- MUST NOT hand-edit src/generated (C-18).
- No build.rs; `specs:check` diffs generated output. `generated/mod.rs` exposes `SPEC_IDS` and `parse(spec_id, json)`.
- The generated types are NOT a validator: typify drops numeric bounds, `minItems` and `x-hn-refine` (`KNOWN_TYPIFY_GAPS` in `tests/fixtures.rs`). Rust consumers range-check those fields or validate through `@hn/validate` first.
- `generated` is `#[rustfmt::skip]`: the generator (prettyplease) owns its formatting.

## Commands
- `cargo check -p hn-specs` / `cargo test -p hn-specs`

## Tests
`tests/fixtures.rs`: every valid fixture parses with its generated type; every invalid one is rejected except `KNOWN_TYPIFY_GAPS` (shrinks when typify improves and grows only for a new invalid fixture whose rule typify cannot express).

## Read first
docs/architecture/11-contracts.md; ADR-0004, ADR-0009
