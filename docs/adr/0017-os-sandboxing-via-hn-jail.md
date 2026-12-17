---

id: ADR-0017
title: Sandbox every untrusted child with hn-jail, failing closed
status: Accepted
date: 2026-12-17
deciders: [maintainer]
source: Implementation doc › Sandboxing and trust boundaries; Decision log (Windows sandbox); council round 1 (Warden)
supersedes: []
constraints: [C-06, C-07, C-08, C-09]
tags: [sandbox, security, hn-jail]
---

# ADR-0017: Sandbox every untrusted child with hn-jail, failing closed

## Context

agentd, local MCP servers, skill scripts, importers and `engined` run code the user did not write. OS sandbox primitives differ per platform and are sometimes missing: Landlock ABI below 4, user namespaces blocked by AppArmor on Ubuntu 24.04+, a deprecated `sandbox-exec` on macOS, an alpha Windows path. Nothing in the original plan forbade launching a child unjailed when a primitive is missing.

## Decision

Every untrusted child is launched only by `apps/host/src/launcher` through the Rust **`hn-jail`** launcher, as a sibling (never nested), and **fails closed** (C-06, C-07).

| Target            | Mechanism                                                                        | Network                                                |
| ----------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------ |
| macOS             | Seatbelt profile generated per child, deny by default                            | Only the host's local proxy port                       |
| Linux             | bubblewrap namespaces + seccomp + Landlock (ABI 4+)                              | No network namespace; proxy over a bind-mounted socket |
| Windows           | Dedicated sandbox user, write-restricted token, Windows Filtering Platform rules | Loopback to proxy ports only                           |
| Docker (headless) | Container per connector: capabilities dropped, read-only root, no host network   | Proxy sidecar                                          |

- If a primitive is unavailable, the child does not start and Doctor reports it. Unjailed agentd exists only in dev (`HN_DEV_UNJAILED=1`), inert in release builds, never in CI.
- v1 profiles: skill scripts and `engined` get no network and no sockets; home directory unreadable (C-08). Profiles are data under `crates/hn-jail/profiles/` with golden tests.
- One IPC socket per child; caller identity = which socket (C-09).

## Options considered

| Option                                                                     | Pros                                                       | Cons                                                  | Why not                                              |
| -------------------------------------------------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------- | ---------------------------------------------------- |
| Own launcher following the open-source `srt` pattern, fail closed (chosen) | Same approach as Claude Code and Codex; per-child profiles | Three OS backends to maintain                         | —                                                    |
| Windows AppContainer                                                       | OS-native                                                  | Not the approach Codex uses for arbitrary executables | Sandbox user + restricted token + WFP chosen instead |
| Degrade to unjailed when a primitive is missing                            | Works everywhere                                           | Silent loss of the security model                     | Violates C-07                                        |

## Consequences

- **Easier:** one place to audit isolation; boundary tests per OS.
- **Harder:** some Linux hosts need an AppArmor profile; Windows may slip (scope valve: Windows becomes v1.0.x, never unsandboxed).
- **Follow-up:** build order: egress gateway first, then macOS and Linux, then Windows, then WASM tools, then containers.

## Revisit when

Spike c fails, macOS removes `sandbox-exec`, or the Windows boundary tests are not green by the phase 2 exit.

## Links

[07-sandbox-and-egress](../architecture/07-sandbox-and-egress.md) · [threat model](../security/threat-model.md) · [SECURITY](../../SECURITY.md) · [ADR-0018](0018-egress-gateway-and-taint.md) · [ADR-0019](0019-run-scoped-capability-handles.md)
