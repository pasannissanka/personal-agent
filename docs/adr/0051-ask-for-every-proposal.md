---
id: ADR-0051
title: Ask the user for every Proposal and bind the yes to the records as they were
status: Proposed
date: 2026-12-27
deciders: [maintainer]
source: WS02-P4-03
supersedes: []
constraints: [C-04, C-11, C-13, C-19, C-29]
tags: [approvals, propose, entities, security]
decision: No Proposal changes a record before the user says yes. The yes holds for the exact Proposal and for the records as they were when hostd asked.
---

# ADR-0051: Ask the user for every Proposal and bind the yes to the records as they were

## Context

`propose` is the first way for an agent to change the user's records. The design applies a reversible change at once and gives the user 10 seconds to undo it, but there is no undo yet. An approval is bound to the tool and its arguments ([ADR-0039](0039-approval-events-used-once.md)). A Proposal names records by id, so its arguments stay the same when such a record changes while the user thinks about it. An approval was also asked for before anything checked the arguments.

## Decision

Every call of `propose` waits for the user, and `hostd` changes the records only when nothing that the Proposal names has changed since. No permission rule can loosen this. A rule can still deny the call.

- **Check first, then ask.** `hostd` checks the spec, every id and what the event log would refuse before the user sees anything. An id that the run may not see gets the same answer as an unknown one.
- **Bound to the records.** The request for approval holds a hash of every record that the Proposal names: those that it changes, points to or rests on. When the hash differs after the yes, the Proposal is refused as `stale`, nothing changes and the approval is used up.
- **`hostd` sets the risk.** A deletion is `irreversible`, because an id never comes back. Everything else is `reversible`. A Proposal about a `transaction` or a `booking` counts as `money` and is denied (C-13). A `budget` or a `trip` is a plan and allowed.
- **All or nothing.** The changes are events of one transaction. A new record is at least as private as what the run has seen (C-04). It is `system`, or `untrusted` when the run may have read untrusted text (C-19): the user's yes raises neither.
- **Shown in plain words.** `hn approvals` shows each change with the old and the new value. The words of the model are in quotes and marked as its own. `hostd` adds the old values to the arguments that it lists, under the key `records`, which no Proposal can have.

## Options considered

| Option                                                | Pros                                   | Cons                                                           | Why not                                     |
| ----------------------------------------------------- | -------------------------------------- | -------------------------------------------------------------- | ------------------------------------------- |
| Ask for every Proposal (chosen)                       | Nothing changes without a yes          | One more step for small changes                                | —                                           |
| Apply reversible changes at once                      | As designed                            | A wrong change stays, because nothing can undo it              | Needs the undo first                        |
| Bind the yes to the arguments alone                   | No new field                           | A yes from yesterday can overwrite what the user changed today | The user agreed to something else           |
| Store copies of the old records in the approval       | The user sees the state at that time   | More private text in a log that never forgets                  | The hash is enough to notice a change       |
| Allow transactions, as notes of what was paid         | The user can note an expense by asking | A record looks like a payment, and engines will count on it    | Can be allowed later; the other way is hard |
| A field of its own for the old values in the contract | Clearer for other clients              | A new version of the local contract                            | With the Approvals screen, the next client  |

## Consequences

- **Easier:** shifts, tasks and plan blocks can enter the node, and every change has a yes in the log.
- **Harder:** a plan with many blocks is one long question. A change to any record that it names means asking again.
- **Debt accepted:** `hn rules` shows `propose` like any other tool, so its preview does not say that it always asks. The log refuses a record above 256 KiB, and that size includes fields that the run may not see, so a refusal can hint at the size of a large hidden field, never at its content. After a crash between the yes and the change, the user is asked again (ADR-0039).
- **Follow-up:** the undo, and with it a new decision about reversible changes; the old values as a field of the contract.

## Revisit when

There is an undo, or users say yes to most Proposals without reading them.

## Links

[04-tools-permissions-hooks](../architecture/04-tools-permissions-hooks.md) · [06-data-model](../architecture/06-data-model.md) · [ADR-0039](0039-approval-events-used-once.md) · [ADR-0049](0049-name-an-output-schema-instead-of-sending-one.md) · [C-13](../../CONSTRAINTS.md#c-13)
