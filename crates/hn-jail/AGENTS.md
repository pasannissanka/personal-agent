# hn-jail — OS sandbox launcher
Zone: trusted-host · Workstream: WS03 · Active from: P1 · Status: stub

## Purpose
Binary the host launcher spawns to jail children (agentd, MCP stdio servers, skill scripts, engined). Per-OS backends behind cfg(target_os).

## Owns / does not own
Owns: per-OS sandbox profiles and the jail launcher. Does not own: spawn policy (apps/host launcher).

## May import / must not import
May depend on: hn-specs; landlock/seccompiler only under cfg(target_os=linux). No network crates. No crate may depend on hn-jail; it is a binary the host spawns.

## Invariants
- MUST fail closed; no silent unjailed fallback (C-07).
- skill-script and engined profiles have no network (C-08).
- NEVER use unsafe in stubs; workspace forbids it (C-25).

## Commands
- `cargo check -p hn-jail` / `cargo test -p hn-jail`

## Tests
Unit tests in-crate (`#[cfg(test)]`); stub has a smoke test.

## Read first
docs/architecture/07-sandbox-and-egress.md; ADR-0017
