---
id: ADR-0039
title: Store approvals as requested, decided and used events, and use one up before its call runs
status: Proposed
date: 2026-12-23
deciders: [maintainer]
source: WS02-P1-08
supersedes: []
constraints: [C-01, C-04, C-12, C-13]
tags: [approvals, event-log, security]
decision: An approval covers one exact call of one run. It is requested, decided by the user and used through events, and it is used up before the call runs, so a crash never gives it back.
---

# ADR-0039: Store approvals as requested, decided and used events, and use one up before its call runs

## Context

An approval is bound to a hash of the tool and its arguments (C-13), and `agentd` repeats the approved call, possibly hours later and after a restart ([ADR-0034](0034-host-keeps-paused-run-state.md)). Open were what the log stores, when an approval counts as used, and what happens when the node stops between using it and running the call. Stored events are never rewritten ([ADR-0036](0036-entity-events-and-arrival-order.md)).

## Decision

Approvals are a projection of three kinds of event, and the projector refuses any that does not fit.

- **Events.** `approval.requested` holds the run, tool, risk, arguments and call hash; its id is the approval's id. `approval.decided` holds `approved` or `rejected` and counts only with trust `user`. `approval.used` holds the run, the risk and the call hash.
- **One use, before the call.** `approval.used` is on disk before the call runs. It needs an approved, unused approval with the same run, risk and hash: when a tool's risk class changes while an approval waits, the user is asked again. If the call then fails or the node stops, the user is asked again.
- **The hash** is SHA-256 over `{ args, tool }` as canonical JSON (RFC 8785). Arguments that do not survive a JSON round trip exactly are refused, because two different calls could then share a hash.
- **Only `ask` can be approved.** What permissions or hooks deny stays denied, and a money call never gets an approval.
- **One answer.** An unknown, undecided, rejected or used approval, another run, another risk and a changed call all give `approval_invalid`.

## Options considered

| Option                                     | Pros                                    | Cons                                                          | Why not                          |
| ------------------------------------------ | --------------------------------------- | ------------------------------------------------------------- | -------------------------------- |
| Used before the call runs (chosen)         | A call never runs twice on one approval | After a crash the user is asked again, maybe for a done write | —                                |
| Used after the call succeeded              | No second question after a crash        | A crash in between lets the same write run twice              | A message could be sent twice    |
| A table without events                     | Smaller log                             | No record of who approved what, and replay loses approvals    | The log is the source of truth   |
| Store the hash only, without the arguments | Less private content in the log         | The card cannot show what is approved after a restart         | The user must see the exact call |

## Consequences

- **Easier:** the Approvals inbox and the audit trail read the same events.
- **Harder:** after a crash nobody knows whether the call ran. The card should say so when the same call is asked again.
- **Debt accepted:** arguments stay in the append-only log, as `local_only`, until there is a design for erasure. Approvals do not expire yet; one is useless once its run has ended, because every call needs a live run handle. The number of open approvals has no limit here; dispatch sets one per run.
- **Follow-up:** dispatch (WS02-P1-09) and closing the approvals of an ended run (WS02-P1-10).

## Revisit when

Users are often asked again after a crash, or a standing approval for repeated calls is wanted.

## Links

[04-tools-permissions-hooks](../architecture/04-tools-permissions-hooks.md) · [ADR-0034](0034-host-keeps-paused-run-state.md) · [C-13](../../CONSTRAINTS.md#c-13)
