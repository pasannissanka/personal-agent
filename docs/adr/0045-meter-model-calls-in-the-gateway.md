---
id: ADR-0045
title: Meter model calls in the gateway, and take a run's data-class mark from the host's record alone
status: Accepted
date: 2026-12-24
deciders: [maintainer]
source: WS03-P1-06
supersedes: []
constraints: [C-03, C-04, C-10, C-11, C-12]
tags: [egress, taint, budget, dispatch, security]
decision: hostd counts each model request as a turn before it goes out and charges its cost from the provider's answer. The mark of a run comes only from what the host gave it, and a run never starts above its clearance.
---

# ADR-0045: Meter model calls in the gateway, and take a run's data-class mark from the host's record alone

## Context

A run's turns and spending came from `run.usage`, which agentd sends. A compromised agentd could leave it out, and then nothing limited its model calls. A call that was open when its run ended was charged to nobody. ADR-0034 left open whether paused state raises the mark of the run that gets it back. It was also open whether a subagent may start with a mark above its clearance, and what holds back an agentd that names another job for a call.

## Decision

The gateway counts. A model request is a turn as soon as it goes out, and a run without turns or budget gets 402 and no request.

- **Cost** is the token count in the provider's answer times the price of the tier that was used. An answer without a count, or one that was cut or stopped, costs one token for each byte sent and received, or the last count if that is higher. For text that is more than the real price, on purpose. A request that got no answer costs its bytes too, because the provider can have read it. One that the provider answered with an error costs nothing, but its turn is used. Streamed answers always ask for the count.
- **A subagent uses one turn of its parent** when it starts. Without that, subagents one after another could send requests that fail, and so cost nothing, without end.
- **After the end.** The charge of an open call reaches the ancestors also when the run has ended. `run.usage` has no effect any more.
- **Paused state does not raise the mark.** The state is made of what the run has read, and the host's record has the mark for that. The record alone counts, also after a restart.
- **No run starts above its clearance.** A brief has the class of its parent's mark, and the agent's prompt has a class too ([ADR-0044](0044-runs-carry-their-agent-definition.md)). A run that may not see one of them does not start.
- **Mark and tier hold back a call, not its job.** agentd names the job, so the job's own data class is a rule for an honest agentd only. The tier's class and the run's mark always hold. A run on the local tier, and each of its subagents, reaches no cloud tier under any job.

## Options considered

| Option                                        | Pros                                        | Cons                                                                       | Why not                                                           |
| --------------------------------------------- | ------------------------------------------- | -------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Count in the gateway (chosen)                 | Cannot be left out; one place for each call | The gateway reads the token count in answers                               | —                                                                 |
| Trust `run.usage`                             | Nothing to build                            | A compromised agentd has no limit                                          | The limit is there for exactly that case (C-12)                   |
| Reserve the highest possible price first      | The budget is never exceeded                | A byte is far more than a token, so normal parallel calls would be refused | Too strict for what it protects                                   |
| Raise the mark to `local_only` on each resume | Covers text of other runs in a false state  | Every approval would cut a cloud run off from its model                    | An honest run would pay for a risk that exists without pauses too |
| Start a subagent above its clearance          | More work gets done                         | Its clearance would mean nothing                                           | C-11                                                              |
| A fixed list of jobs for each run             | A job's data class would hold               | hostd needs the agent's definition for it, which it does not have yet      | Can follow with WS01-P1-06                                        |

## Consequences

- **Easier:** turns and budget hold against a compromised agentd, apart from the debts below, and prices come from the routing file.
- **Harder:** a fallback to another tier is a request of its own and uses a turn, and so does each subagent.
- **Debt accepted:** the cost is known only afterwards, so the calls that are open together (at most 8 for each agentd) can exceed the budget once. What a provider went on to write after a stopped call is not counted. Neither are the tokens that an answer does not show, such as reasoning, when it has no count, or images that cost more than their bytes.
- **Debt accepted:** a compromised agentd can put text of one run in the state, brief or model call of another ([threat model](../security/threat-model.md)). Turns are counted for each run, so a run with `n` turns can cause up to `n` times the turns of a subagent.
- **Follow-up:** WS01 removes `run.usage` from the contract or gives it another use.

## Revisit when

Each run gets its own process, a provider bills in something other than tokens, or hostd knows the jobs of an agent.

## Links

[02-harness](../architecture/02-harness.md) · [07-sandbox-and-egress](../architecture/07-sandbox-and-egress.md) · [ADR-0018](0018-egress-gateway-and-taint.md) · [ADR-0034](0034-host-keeps-paused-run-state.md) · [ADR-0042](0042-model-calls-on-the-child-socket.md)
