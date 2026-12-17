---

id: ADR-0018
title: Route all egress through the host gateway and enforce data-class taint
status: Accepted
date: 2026-12-17
deciders: [maintainer]
source: Implementation doc › Sandboxing (rules), Agent runtime (SDK setup); Agent harness doc › Hooks, permissions and safety; council round 1 (Warden)
supersedes: []
constraints: [C-03, C-04, C-20, C-21]
tags: [egress, privacy, security]
---

# ADR-0018: Route all egress through the host gateway and enforce data-class taint

## Context

Gmail, DM and finance text are `local_only`: they must never leave the node, not even pseudonymized. Model routing in agentd is advisory and could be steered by injected text. A single convenience `fetch` in the wrong module bypasses every policy. The release gate requires an egress audit that finds no email or DM text in outbound traffic.

## Decision

All network egress goes through `apps/host/src/egress`, the single choke point; no other module or child has direct network access (C-03).

- The gateway enforces a host:port allowlist and a private-IP and DNS-rebinding denylist, attaches tokens (RFC 8707-bound), and keeps the egress audit log, the only network record.
- The host tracks the highest data class each run has seen (per-run taint) and blocks egress that class does not allow; `local_only` never reaches a cloud model, with no cloud fallback (C-04).
- Context assembly strips `local_only` data before cloud calls; the `/llm` proxy enforces again as a backstop.
- No trace or telemetry export (C-20); secrets never appear in logs or prompts (C-21).

## Options considered

| Option                                              | Pros                                                          | Cons                                  | Why not              |
| --------------------------------------------------- | ------------------------------------------------------------- | ------------------------------------- | -------------------- |
| Single gateway in the host + per-run taint (chosen) | One audited place; enforcement independent of agent behaviour | Every network feature goes through it | —                    |
| Per-module network with lint rules only             | Less plumbing                                                 | No runtime enforcement of data class  | Lint cannot see data |
| Trust agentd's model routing                        | Simple                                                        | Advisory and steerable by injection   | Not enforcement      |

## Consequences

- **Easier:** the release egress audit (`tools/egress-audit`) has one path to observe.
- **Harder:** every new spec field must declare a data class; canary tests on the context assembler and `/llm` proxy.

## Revisit when

The v2 standby capsule needs pseudonymized egress, or a new integration kind needs a protocol the gateway cannot proxy.

## Links

[07-sandbox-and-egress](../architecture/07-sandbox-and-egress.md) · [privacy](../design/privacy.md) · [threat model](../security/threat-model.md) · [ADR-0013](0013-memory-and-retrieval-store.md) · [ADR-0025](0025-model-tiers-and-routing-config.md)
