---

id: ADR-0019
title: Bind agent runs to host-minted capability handles over the agentd socket
status: Accepted
date: 2026-12-17
deciders: [maintainer]
source: Agent harness doc › Hooks, permissions and safety (per-run scope); council round 1 (Warden)
supersedes: []
constraints: [C-09, C-10, C-11, C-12, C-13]
tags: [harness, permissions, security]
---

# ADR-0019: Bind agent runs to host-minted capability handles over the agentd socket

## Context

All subagent runs share one agentd process, and the host checks each run's scope (tools, data clearance, risk ceiling, budget, spawn depth) on every call. If the run identity is a field in the message, a compromised agentd can claim the most privileged active run's scope. The source design did not say how run identity crosses the socket.

## Decision

Run scopes are **host-minted opaque handles** (at least 128-bit), issued per run and checked on every call (C-10).

- The scope bound to a handle holds tools, clearance, risk ceiling, budget and depth; a child handle only narrows its parent's (C-11).
- Process identity is the socket: one socket per child, owner-only permissions, peer-credential checked; never a field in the message (C-09).
- Hooks and permission rules evaluate only in `hostd`, may only tighten, and fail closed (C-12).
- Approvals bind to a hash of the tool and canonical arguments; money is never automated (C-13).

## Options considered

| Option                              | Pros                                                  | Cons                              | Why not                              |
| ----------------------------------- | ----------------------------------------------------- | --------------------------------- | ------------------------------------ |
| Host-minted opaque handles (chosen) | A compromised agentd cannot forge another run's scope | Handle lifecycle to manage        | —                                    |
| Run ID as a message field           | Simple                                                | Forgeable by a compromised agentd | Escalation path                      |
| One agentd process per run          | Strong isolation                                      | Process cost per run              | Deferred; revisit with residual risk |

## Consequences

- **Easier:** reasoning about escalation inside the shared agentd process.
- **Debt accepted:** a code-execution bug in agentd still sees the handles of all active runs; general code execution stays out of v1 for this reason.

## Revisit when

A per-run process model becomes affordable, or depth-2 workers arrive (v2).

## Links

[04-tools-permissions-hooks](../architecture/04-tools-permissions-hooks.md) · [threat model](../security/threat-model.md) · [ADR-0002](0002-split-processes-by-trust.md) · [ADR-0014](0014-flat-subagents-in-v1.md)
