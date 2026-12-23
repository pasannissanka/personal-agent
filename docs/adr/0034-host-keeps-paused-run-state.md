---

id: ADR-0034
title: The host keeps a paused run's state and agentd repeats the approved call
status: Accepted
date: 2026-12-23
deciders: [maintainer]
source: WS01-P1-01
supersedes: []
constraints: [C-01, C-04, C-10, C-13]
tags: [ipc, approvals, harness]
decision: agentd hands its opaque paused state to hostd, gets it back on resume, and repeats the approved call, which hostd hashes again and accepts once.
---

# ADR-0034: The host keeps a paused run's state and agentd repeats the approved call

## Context

An approval can arrive hours after the call that needed it, when `agentd` or the whole node has restarted. The architecture says the host persists the run's interruption state, but IPC v0 had no message for it, and its `run.resume` named no run. It also left open who executes the call once it is approved.

## Decision

- After an `interrupted` result, `agentd` sends `run.pause` with its state: an opaque string that the host stores with the run and never interprets. It is `local_only`.
- `run.resume` carries that state plus everything a fresh `agentd` needs: run id, agent, tier, tools and a handle, which may be a new one.
- `agentd` then repeats the same `tool.call`, adding `approval_id`. The host hashes the call it received again, compares it with the approved hash, and accepts each approval once (C-13). The id only names the approval; it proves nothing.

## Options considered

| Option                                       | Pros                                                                             | Cons                                                     | Why not                                              |
| -------------------------------------------- | -------------------------------------------------------------------------------- | -------------------------------------------------------- | ---------------------------------------------------- |
| agentd repeats the call (chosen)             | Matches how the Agents SDK resumes; every call takes the same path through hostd | The host must hash again and track used approvals        | —                                                    |
| Host executes on approval and returns result | Nothing to repeat, so nothing to swap                                            | A second execution path beside dispatch, scope and hooks | Two paths to keep equally strict                     |
| agentd keeps its own state                   | No new message                                                                   | Lost on restart; agentd has no storage of its own (C-01) | Approvals would only work while agentd stays running |

## Consequences

- **Easier:** a run survives a restart, and dispatch has one path for every call.
- **Harder:** the state holds conversation content, so the host must store and delete it like the rest of the session.
- **Debt accepted:** `agentd` is untrusted, so a compromised one can hand over false state, which then outlives a restart. It cannot widen scope or reuse an approval, which live in the host. It can carry text from another run, or injected instructions, that this run's recorded taint does not cover; a compromised agentd can already mix runs while it is alive. We accept that for v1, as in [ADR-0019](0019-run-scoped-capability-handles.md). Follow-up: WS03-P1-06 decides whether delivering state raises a run's taint; WS02-P1-08, WS02-P1-09 and WS02-P1-10 enforce the rest.

## Revisit when

The harness no longer uses the Agents SDK, or paused state outgrows the 4 MiB limit.

## Links

[01-trust-zones-and-processes](../architecture/01-trust-zones-and-processes.md) · [02-harness](../architecture/02-harness.md) · [ADR-0019](0019-run-scoped-capability-handles.md)
