# hn-jail — OS sandbox launcher
Zone: trusted-host · Workstream: WS03 · Active from: P1 · Status: Linux backend active; Windows backend not used by hostd yet; macOS refuses

## Purpose
Binary the host launcher spawns to jail children (agentd, MCP stdio servers, skill scripts, engined). Per-OS backends behind cfg(target_os).

## Owns / does not own
Owns: per-OS sandbox profiles and the jail launcher. Does not own: spawn policy (apps/host launcher).

## May import / must not import
May depend on: hn-specs; landlock/seccompiler/libc only under cfg(target_os=linux); windows-sys only under cfg(target_os=windows). No network crates. No crate may depend on hn-jail; it is a binary the host spawns.

## Invariants
- MUST fail closed; no silent unjailed fallback (C-07). Every failure is a typed refusal on the status channel, never a panic.
- skill-script and engined profiles have no network (C-08).
- `unsafe` ONLY in `src/sys.rs`, each block with a `// SAFETY:` comment (C-25).
- NEVER read an environment variable that selects or loosens a jail.

## Commands
- `cargo check -p hn-jail` / `cargo test -p hn-jail`
- `cargo test -p hn-jail --test linux -- --include-ignored` needs bubblewrap, user namespaces and Landlock ABI 4 (Linux 6.7). WSL's 5.15 kernel is too old; the `jail` CI job runs it.
- `cargo clippy -p hn-jail --all-targets --target x86_64-pc-windows-msvc` checks the Windows code from Linux. Its tests run in the `jail` CI job.

## Tests
Unit tests in-crate (`#[cfg(test)]`); `tests/linux.rs` runs the real binary with python3 as the child; `tests/windows.rs` runs it on Windows with Bun as hostd and itself as the child; `tests/windows_ways_out.rs` tries to get out, beside a control without the jail (needs an administrator); `tests/no_backend.rs` checks the refusal on macOS.

## Read first
README.md (the launcher's contract); docs/architecture/07-sandbox-and-egress.md; ADR-0017, ADR-0052
