---
id: ADR-0042
title: Keep runs as events, their paused state in a plain table, and end what a restart interrupted
status: Proposed
date: 2026-12-24
deciders: [maintainer]
source: WS02-P1-10
supersedes: []
constraints: [C-01, C-10, C-11, C-13, C-19]
tags: [sessions, approvals, memory, event-log, security]
decision: A run is a projection of events with its parent, budget and marks. Its paused state is a row outside the log. After a restart only paused runs come back, and only with their parent.
---

# ADR-0042: Keep runs as events, their paused state in a plain table, and end what a restart interrupted

## Context

The host keeps the state of a paused run and never reads it ([ADR-0034](0034-host-keeps-paused-run-state.md)). That state can take 4 Mi characters and has to go when the run ends, but the log is append-only and takes events of at most 256 KiB. A run also has a parent that pays for it (C-11), a data-class mark (C-04), and approvals that nobody can use once it has ended ([ADR-0039](0039-approval-events-used-once.md)). A tainted run may write only candidate memory (C-19), so the host has to know which runs are tainted.

## Decision

Runs are a projection of `run.started`, `run.paused`, `run.resumed`, `run.returned`, `run.counted` and `run.ended`, and the projector refuses any that does not fit.

- **Counters.** Every event after the start, except `run.resumed`, carries the turns, spending, mark and untrusted flag of the run and of its ancestors. None of them ever goes down. `run.counted` stores what changes while the run or an ancestor is paused, because a call or a model turn can finish after the pause. If it cannot be stored, the paused run ends. So does a run that goes on spending after its limit in that time, or it could fill the log.
- **Paused state** is one row per run in `run_state`. It is not in the log, replay leaves it alone, and it goes when the run ends.
- **Delivery.** A run can pause only while it has an approval that is undecided, or decided and not delivered. `run.resumed` is on disk before agentd hears of it. If agentd refuses, `run.returned` takes it back, or the run ends when no approval is open any more.
- **Restart.** A paused run comes back when its state is there, an approval is open and its parent came back. Every other run has ended. What a running subagent had left counts as spent by its ancestors, because nobody knows how much it used.
- **End.** The end of a run closes its undecided and unused approvals in the same append, with `approval.closed`.
- **Untrusted flag.** A run is untrusted from the start unless the caller says that only the user or the host wrote its brief. It becomes untrusted with the first tool result that is not marked `trusted`, and stays so. Its subagents inherit it. Active memory counts as trusted: a run without the flag wrote it, or the user did or promoted it.

## Options considered

| Option                                      | Pros                               | Cons                                               | Why not                                      |
| ------------------------------------------- | ---------------------------------- | -------------------------------------------------- | -------------------------------------------- |
| Events, with the state in a table (chosen)  | Replay works, and the state can go | Two places, so a restart compares them             | —                                            |
| State in the log                            | One place                          | Never deleted, and too large for an event          | Breaks ADR-0034                              |
| Resume running runs after a restart         | Less lost work                     | A write that already ran could run again           | Same reason as in ADR-0039                   |
| Bring back a child without its parent       | Less lost work                     | Nobody pays for it or gets its result              | It would escape the budget of its parent     |
| Take the untrusted flag from the data class | No new field                       | A public web page is `shareable` and still hostile | The class says who may see, not who wrote it |

## Consequences

- **Easier:** the audit trail shows why and when each run ended.
- **Harder:** a tool author must say `trusted`, or the memory of every run that uses the tool stays a candidate.
- **Debt accepted:** briefs, summaries and the text of removed memory entries stay in the append-only log, as `local_only`, until there is a design for erasure. The messages of a conversation are not stored yet, so there is no session tree.
- **Debt accepted:** when the store takes no writes at all, the end of a run cannot be stored either, so a restart can bring a paused run back with its last stored counters.
- **Follow-up:** the `memory` tool and which kernel tools are `trusted` (WS06-P1-01), fencing (WS04-P1-03), recovery at start (WS02-P1-12).

## Revisit when

Users often lose work to a restart, or conversations need to be resumed after they ended.

## Links

[02-harness](../architecture/02-harness.md) · [03-context-and-memory](../architecture/03-context-and-memory.md) · [C-11](../../CONSTRAINTS.md#c-11) · [C-19](../../CONSTRAINTS.md#c-19)
