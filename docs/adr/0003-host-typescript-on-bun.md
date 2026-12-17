---

id: ADR-0003
title: Write the host in TypeScript on Bun, gated by the week-1 spike
status: Proposed
date: 2026-12-17
deciders: [maintainer]
source: Implementation doc › Process model (week-1 spike gate); Decision log (Host language); Phase 0 exit gate
supersedes: []
constraints: [C-05]
tags: [host, spike, phase-0]
---

# ADR-0003: Write the host in TypeScript on Bun, gated by the week-1 spike

> **Proposed.** The criteria below are fixed **before** any spike code exists, so the bar cannot move after results. Day 5 of phase 0 pastes results into Evidence and flips the status.

## Context

The maintainer prefers one language across host, harness runtime and clients, and the agent and MCP SDKs are TypeScript-first. The host must embed SQLCipher and sqlite-vec in a `bun build --compile` binary on every release target, reach the OS keychain, fit on a Raspberry Pi 4, and be notarizable. Each of these is unproven. macOS is the sharpest risk: `bun:sqlite` uses Apple's SQLite, which blocks extensions, so a custom SQLite embedded in a compiled binary is required.

## Decision

`hostd` is TypeScript compiled with `bun build --compile` for v1, with a short audited dependency allowlist (`apps/host/deps.allowlist.json`, C-05), **if** spikes a1, a2, a3, c and d pass on the tier-1 targets below. If the spike fails, only the host is rewritten in Rust behind the same IPC contract; agentd and the clients are unaffected.

- Spike code lives on branch `spike/w1-host-runtime`, is never merged, and runs on all targets via a `workflow_dispatch` job.
- Spike b decides the agentd runtime (Bun or Node) and is recorded in [ADR-0005](0005-openai-agents-sdk-behind-llm.md), not here.

### Targets (six)

| Triple                      | Tier | CI runner        | A failure here means                         |
| --------------------------- | ---- | ---------------- | -------------------------------------------- |
| `aarch64-apple-darwin`      | 1    | macos-15         | No-go (or partial, with maintainer sign-off) |
| `x86_64-apple-darwin`       | 1    | macos-15-intel   | No-go (or partial, with maintainer sign-off) |
| `x86_64-pc-windows-msvc`    | 1    | windows-2025     | No-go (or partial, with maintainer sign-off) |
| `aarch64-pc-windows-msvc`   | 2    | windows-11-arm   | Target deferred to v1.0.x; **not** a no-go   |
| `x86_64-unknown-linux-gnu`  | 1    | ubuntu-24.04     | No-go (or partial, with maintainer sign-off) |
| `aarch64-unknown-linux-gnu` | 1    | ubuntu-24.04-arm | No-go (or partial, with maintainer sign-off) |

### Go/no-go criteria

| Spike (ID)    | Check                                                                                                                                                                                                             | Targets                                                     | Pass when                                                                                                       | Result | Run |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ------ | --- |
| a1 (P0-SPK-a) | `bun build --compile` binary opens a SQLCipher DB (key from env), loads sqlite-vec, runs an FTS5 query and a KNN query, writes and reads 10k rows                                                                 | All six                                                     | Every step succeeds on every tier-1 target                                                                      |        |     |
| a2 (P0-SPK-a) | Keychain round-trip (`Bun.secrets` or FFI)                                                                                                                                                                        | macOS, Windows, Linux with libsecret; headless Linux/Docker | Round-trip succeeds; headless fallback chosen and written down                                                  |        |     |
| a3 (P0-SPK-a) | Idle RSS and RSS after 10k memory rows                                                                                                                                                                            | Raspberry Pi 4, 4 GB                                        | Within budgets set on day 1 (proposed: hostd ≤150 MB, agentd ≤250 MB)                                           |        |     |
| b (P0-SPK-b)  | `@openai/agents` on Bun **and** Node: one turn with a tool call against `llama-server` through a custom fetch over a local socket, tracing export off, `RunState` serialized at an approval interrupt and resumed | Bun and Node                                                | Records the agentd runtime in ADR-0005; does not gate this ADR                                                  |        |     |
| c (P0-SPK-c)  | `hn-jail`: minimal Seatbelt profile and bwrap+Landlock profile                                                                                                                                                    | macOS, Linux                                                | Child cannot read `~/.ssh` or open any socket other than the proxy's; Ubuntu 24.04 AppArmor userns caveat noted |        |     |
| d (P0-SPK-d)  | `codesign --options runtime` plus notarytool on a Bun-compiled binary with the needed entitlements (JIT)                                                                                                          | macOS                                                       | Notarization succeeds (if it fails here, phase 2 fails)                                                         |        |     |

**Outcomes.** Go: status Accepted. No-go: status Rejected, and a new ADR "Host in Rust behind the same IPC" (Accepted, referencing this one) re-baselines phase 1. Partial (one target fails): Accepted with the dropped or deferred target recorded, which needs explicit maintainer sign-off.

## Evidence

<!-- Day 5 of phase 0: paste the results table (pass/fail, numbers) and the CI run URLs here. -->

## Options considered

| Option                                       | Pros                                                        | Cons                                                                            | Why not                                           |
| -------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------- |
| TypeScript on Bun, behind the spike (chosen) | One language with agentd and clients; maintainer preference | Native SQLite extensions and notarization in compiled Bun binaries are unproven | —                                                 |
| Rust host from day one                       | Static SQLCipher/sqlite-vec; smaller dependency surface     | Second language in the core; slower for a solo developer                        | Kept as the fallback behind the same IPC contract |

## Consequences

- **Easier:** shared types and tooling across host, agentd and clients.
- **Harder:** the host's dependency surface on Bun must be held small by the allowlist (C-05) and `repo-guard host-deps`.
- **Follow-up:** phase 0 exit gate requires this ADR to leave Proposed; risk R1 in [milestones-and-risks](../plan/milestones-and-risks.md).

## Revisit when

Any tier-1 target fails a1, a2, a3, c or d; or a Bun minor upgrade changes `--compile` behaviour.

## Links

[01-trust-zones-and-processes](../architecture/01-trust-zones-and-processes.md) · [implementation steps](../plan/implementation-steps.md) · [procurement](../ops/procurement.md) · [ADR-0002](0002-split-processes-by-trust.md) · [ADR-0004](0004-minimal-rust-surface.md)
