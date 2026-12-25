---
id: ADR-0044
title: Send the agent's definition with every run, and end a paused run whose agent has changed
status: Accepted
date: 2026-12-24
deciders: [maintainer]
source: WS01-P1-06
supersedes: []
constraints: [C-04, C-10, C-12, C-27, C-29]
tags: [ipc, harness, registry, security]
decision: run.start and run.resume carry the prompt, job, turn limit, tools and model routing. A paused run goes on only with the very definition that it started with; otherwise the host ends it.
---

# ADR-0044: Send the agent's definition with every run, and end a paused run whose agent has changed

## Context

`agentd` holds no prompts and no configuration (C-27), and a fresh one must be able to resume a run ([ADR-0034](0034-host-keeps-paused-run-state.md)). So the host has to tell it what the agent is. An approval can take days, and the user or a pack update can activate another version of the agent in that time. The host must decide which version the run then goes on with.

## Decision

- **One message is enough.** `run.start` and `run.resume` carry the agent's prompt, its job in the model routing, its turn limit, each tool with its description and argument schema, and the model routing. `agentd` keeps nothing between runs.
- **From the registry.** The prompt is the one of the active `agent` object with the run's agent id. No such object, or two of them in different packs, means no run.
- **A changed agent ends the run.** The host stores the content hash of the definition with the run. On resume it compares that with the active object. If they differ, or there is none, the host ends the run and reports `dispatch.agent_changed`; the approval closes with it.
- **The job follows from the run.** A run that the user started has the job `main_agent`, a subagent `subagent_default`.
- **The brief is fenced unless it can be trusted.** `run.start` says `brief_trusted` when the user or the host wrote the brief, or when a run wrote it for its subagent and had read nothing untrusted until then. This only decides about the fence (C-29). A subagent still counts as untrusted for memory (C-19).

## Options considered

| Option                                               | Pros                                                   | Cons                                                            | Why not                                                              |
| ---------------------------------------------------- | ------------------------------------------------------ | --------------------------------------------------------------- | -------------------------------------------------------------------- |
| End the run when its agent changed (chosen)          | Only active objects are in force, without an exception | The user has to ask again after an update                       | —                                                                    |
| Go on with the old version                           | Nothing is lost                                        | A version that was withdrawn because it was bad goes on         | Breaks the rule of [ADR-0038](0038-registry-events-and-lifecycle.md) |
| Go on with the new version                           | Nothing is lost                                        | The conversation and the approved call come from another prompt | The user approved a call that this agent never made                  |
| Send the definitions and the routing once per agentd | Smaller messages                                       | Two more messages, and an order to keep between them            | A few kilobytes per run do not matter on a local socket              |

## Consequences

- **Easier:** `agentd` can resume any run without asking, and tests describe a run in one frame.
- **Harder:** an update of an agent throws away its paused runs. An update can warn about them first.
- **Debt accepted:** the job does not depend on the agent, so the `pack-architect` cannot have its own job yet (P4). Tool descriptions are the current ones on resume; the host checks every call anyway.
- **Not protected:** the hash covers the definition, not the tools of a connector. Those are pinned by C-16.

## Revisit when

Updates of agents often throw away paused runs, or agents bring their own job.

## Links

[02-harness](../architecture/02-harness.md) · [ADR-0025](0025-model-tiers-and-routing-config.md) · [ADR-0034](0034-host-keeps-paused-run-state.md) · [ADR-0038](0038-registry-events-and-lifecycle.md)
