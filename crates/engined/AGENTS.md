# engined — solver engine
Zone: runtime · Workstream: WS05 · Active from: P1 · Status: stub

## Purpose
Solver engine process: engines decide, LLMs explain (ADR-0021). cp_sat sits behind feature `cpsat`, off by default.

## Owns / does not own
Owns: deterministic solver engines. Does not own: LLM calls or network.

## May import / must not import
May depend on: hn-specs. cp_sat only behind feature `cpsat` (off by default).

## Invariants
- MUST run jailed with no network (C-08).
- Default build has zero dependencies so `cargo check` works offline.

## Commands
- `cargo check -p engined` / `cargo test -p engined`

## Tests
Unit tests in-crate (`#[cfg(test)]`); stub has a smoke test.

## Read first
docs/architecture/02-harness.md; ADR-0021
