---

id: ADR-0004
title: Keep the Rust surface minimal
status: Accepted
date: 2026-12-17
deciders: [maintainer]
source: Implementation doc › Decision log (Where Rust is used); earlier chair decisions (no protocol crates)
supersedes: []
constraints: [C-06, C-08, C-25]
tags: [rust, languages]
---

# ADR-0004: Keep the Rust surface minimal

## Context

Some pieces need direct OS or native access that TypeScript cannot give safely: OS sandbox APIs (Seatbelt, Landlock, seccomp, Windows tokens), native CP-SAT bindings, and the desktop tray, installer and updater. A solo developer pays for every extra language boundary in build time, CI matrix size and review effort.

## Decision

Use Rust only where native access is required; everything else is TypeScript.

- `crates/hn-jail`: the sandbox launcher the host uses for every untrusted child (C-06, C-08).
- `crates/engined`: the CP-SAT solver, JSON over stdio, no secrets; `cp_sat` behind the `cpsat` feature, off by default.
- `apps/desktop/src-tauri`: the Tauri 2 shell (tray, autostart, updater, socket bridge); joins the Cargo workspace in phase 2.
- `crates/hn-specs`: Rust types generated from `specs/dist` ([ADR-0009](0009-zod-to-committed-json-schema.md)).
- No uniffi or WASM protocol crates in v1: one TypeScript `@hn/protocol` serves every client. `unsafe` only in audited modules (C-25).

## Options considered

| Option                                      | Pros                                                                    | Cons                        | Why not                                                                 |
| ------------------------------------------- | ----------------------------------------------------------------------- | --------------------------- | ----------------------------------------------------------------------- |
| Tauri shell, hn-jail, engined only (chosen) | Smallest Rust surface that still gets OS sandboxing and a native solver | Two toolchains in CI        | —                                                                       |
| Rust core (host in Rust)                    | Static native libraries; small dependency surface                       | Second core language        | Held as the spike fallback ([ADR-0003](0003-host-typescript-on-bun.md)) |
| Shared protocol crates for clients          | One implementation for native clients                                   | Bindings layer per platform | One TS `@hn/protocol` covers Expo and Tauri web export                  |

## Consequences

- **Easier:** most contributors and coding agents work in TypeScript only.
- **Harder:** `hn-jail` is security-critical code in the less familiar language; every change needs `sandbox-reviewer`.
- **Follow-up:** `cargo-deny` and `unsafe` confinement (C-25); `rust:check` in `pnpm verify`.

## Revisit when

The host moves to Rust after a spike no-go, or a client needs native protocol code.

## Links

[01-trust-zones-and-processes](../architecture/01-trust-zones-and-processes.md) · [12-repo-and-boundaries](../architecture/12-repo-and-boundaries.md) · [ADR-0017](0017-os-sandboxing-via-hn-jail.md) · [ADR-0021](0021-engines-decide-llms-explain.md)
