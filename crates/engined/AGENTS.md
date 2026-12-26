# engined — solver engine
Zone: runtime · Workstream: WS05 · Active from: P1 · Status: skeleton

## Purpose
Solver engine process: engines decide, LLMs explain (ADR-0021). cp_sat sits behind feature `cpsat`, off by default.

## Owns / does not own
Owns: deterministic solver engines. Does not own: LLM calls or network.

## May import / must not import
May depend on: hn-specs, serde_json. cp_sat only behind feature `cpsat` (off by default).

## Invariants
- MUST run jailed with no network (C-08).
- One `solve-request` on stdin, one `solve-result` on stdout. The types come from `hn-specs`, never by hand; `problem.rs` checks what they drop (limits, `solve-request-references`). serde also takes an object written as a list of its values; every check still runs on it.
- Nothing of a request goes to stderr, also not through a panic or an error of serde (C-26).
- The same request gives the same bytes: no clock, no thread, no iteration over a hash map.
- `cargo check` of the default build needs no OR-Tools.

## Commands
- `cargo check -p engined` / `cargo test -p engined`

## Tests
`tests/engined.rs` runs the program: the contract's fixtures, each limit, and random requests whose plans must hold.

## Read first
docs/architecture/02-harness.md; ADR-0021; the solver section of packages/spec-schema/src/index.ts
