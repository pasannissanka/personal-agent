---

id: ADR-0002
title: Split the node into processes by trust (hostd and agentd)
status: Accepted
date: 2026-12-17
deciders: [maintainer]
source: Implementation doc › Process model; Decision log (Process model)
supersedes: []
constraints: [C-01, C-02, C-03, C-06, C-09]
tags: [process-model, security]
---

# ADR-0002: Split the node into processes by trust (hostd and agentd)

## Context

The node runs LLM-driven agents, user-registered MCP servers and imported skills, all of which may be steered by untrusted text. The same node holds OAuth tokens, the encrypted database and the user's network identity. If anything untrusted shares a process with tokens or the database handle, one prompt injection or malicious dependency reaches everything. The split must follow trust, not language.

## Decision

Run a privileged host, `hostd` (harness kernel), and a tokenless, sandboxed `agentd` (harness runtime) as separate processes.

- `hostd` alone holds tokens, keys and the only database handle, and is the only process with network access, acting as the egress gateway (C-01, C-03).
- `agentd` runs the agent loop, main agent, subagents and context assembly; it reaches the world only through the host's `node` MCP server and its `/llm/*` and `/mcp/*` proxy over a local socket (C-02).
- `hostd` launches every untrusted child (agentd, stdio MCP servers, skill scripts, `engined`) through `hn-jail` as siblings, never nested (C-06); one socket per child, identity = socket (C-09).
- On Linux and Docker agentd runs as a separate OS user; on Windows as a sandbox user.

## Options considered

| Option                         | Pros                                                                                 | Cons                                            | Why not                                                       |
| ------------------------------ | ------------------------------------------------------------------------------------ | ----------------------------------------------- | ------------------------------------------------------------- |
| hostd + jailed agentd (chosen) | Untrusted code never holds tokens or writes the DB directly; one audited choke point | IPC contract to maintain; two processes to ship | —                                                             |
| One process                    | Simplest to build and debug                                                          | Secrets and untrusted agents share memory       | Untrusted packs, connectors and skills must never hold tokens |

## Consequences

- **Easier:** auditing (one small privileged process with a dependency allowlist, [ADR-0003](0003-host-typescript-on-bun.md)); swapping the host language without touching agentd ([ADR-0003](0003-host-typescript-on-bun.md)).
- **Harder:** every capability crosses an IPC boundary; tests need the testkit fake host and IPC cassettes.
- **Debt accepted:** all subagent runs share one agentd process, so a code-execution bug there exposes every active run's scope. Mitigated by run-scoped handles ([ADR-0019](0019-run-scoped-capability-handles.md)) and by keeping general code execution out of v1.

## Revisit when

A per-run agentd process becomes affordable, or a general code-execution tool is proposed.

## Links

[01-trust-zones-and-processes](../architecture/01-trust-zones-and-processes.md) · [threat model](../security/threat-model.md) · [ADR-0017](0017-os-sandboxing-via-hn-jail.md) · [ADR-0018](0018-egress-gateway-and-taint.md)
