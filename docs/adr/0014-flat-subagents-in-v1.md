---

id: ADR-0014
title: Keep subagents flat in v1
status: Accepted
date: 2026-12-17
deciders: [maintainer]
source: Agent harness doc › Main agent, subagents and routing (nesting rule)
supersedes: []
constraints: [C-10, C-11]
tags: [harness, subagents]
---

# ADR-0014: Keep subagents flat in v1

## Context

Subagents are generated at runtime from `AgentDefinition`s, often by the pack-architect. Deep nesting multiplies scopes to check, budgets to meter and ways for a child to gain rights its parent did not have. All runs share the agentd process ([ADR-0002](0002-split-processes-by-trust.md)).

## Decision

In v1 only the main agent spawns subagents: `maxSpawnDepth = 1`.

- A session may spawn only if its tools include `run_subagent` and the host's depth limit allows it.
- The validator rejects any generated `AgentDefinition` that lists `run_subagent`.
- The host's hard ceiling is two levels, reserved for v2 built-in read-only `reader` and `researcher` workers.
- A child never exceeds its parent: data clearance, risk ceiling, budget and tools only narrow (C-11); scopes are host-minted handles (C-10).
- `parent_session_id` is stored from day one, so depth 2 needs no migration.

## Options considered

| Option                 | Pros                                          | Cons                                                  | Why not        |
| ---------------------- | --------------------------------------------- | ----------------------------------------------------- | -------------- |
| Flat, depth 1 (chosen) | Small scope surface; simple budgets and audit | Long documents must be handled by the subagent itself | —              |
| Depth 2 now            | Cheap local readers for long PDFs             | More scope checks before the sandbox matures          | Deferred to v2 |
| Unlimited nesting      | Flexible                                      | Unbounded cost and scope surface                      | Unsafe         |

## Consequences

- **Easier:** reasoning about run scopes; routing evals.
- **Follow-up:** property test that generated definitions with `run_subagent` are rejected.

## Revisit when

v2 adds the built-in `reader`/`researcher` workers.

## Links

[02-harness](../architecture/02-harness.md) · [ADR-0001](0001-agent-harness-architecture-and-naming.md) · [ADR-0019](0019-run-scoped-capability-handles.md)
