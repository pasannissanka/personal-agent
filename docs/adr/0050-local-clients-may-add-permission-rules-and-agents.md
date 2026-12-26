---
id: ADR-0050
title: Let local clients add permission rules and agents after a preview
status: Accepted
date: 2026-12-26
deciders: [maintainer]
source: WS01-P4-03
supersedes: []
constraints: [C-04, C-09, C-11, C-12, C-13, C-16, C-19, C-26, C-30]
tags: [ipc, cli, registry, permissions]
decision: The user adds and retires their own permission rules and agents over the local endpoint, in two steps, and never a vendor's object.
---

# ADR-0050: Let local clients add permission rules and agents after a preview

## Context

The registry can hold permission rules and agents, but nothing can put a user's own ones in force: rules that ask first do not work, and only the vendor's main agent exists. Both change what the node may do. A rule that is replaced or removed can drop a `deny`, and an agent brings tools and a clearance. ADR-0046 lets local clients decide approvals, but not change the registry. The user also has no way yet to answer a question of a run or to see what is left of the budget.

## Decision

A local client may list, add and retire registry objects of the kinds `permission` and `agent`, and `hostd` tells the user what would change before it does.

- **Two steps.** `object.preview` changes nothing. It answers with the calls that would get a looser or a stricter answer, or with what the agent may do before and after. The answer has a hash of the change, of that effect and of the object that would be replaced. `object.apply` repeats the change with the hash. `hostd` works everything out again and refuses with `changed` when the hash differs. It keeps nothing between the two steps.
- **The preview is complete.** Every call that gets a looser answer is in it; what `hostd` cannot say exactly, it reports as looser. For an agent it shows the grants, and the client says when the prompt or the rest of the body differs.
- **`hostd` says who made it.** The client sends kind, id, version and body. `hostd` sets the author `user`, the state and the content hash, and checks the body as the registry does for its kind. The body arrives as JSON and never as a pack file (C-30).
- **What it can never do:** change or retire an object that the user did not make, or take an id that such an object uses in any pack (`not_yours`); add another kind, such as a hook, a tool or an MCP server (C-16); loosen a default, because the strictest rule wins (C-12); let an agent start others (C-11); allow money (C-13). Whatever an agent is given, each run still has its own scope and approvals.
- **Only the user.** These requests exist only in the local contract. `agentd` has no such message and there is no tool for it (C-09).
- **Questions.** `run.asked` names the questions that a run waits for, and `question.answer` answers one. A typed answer counts as the user's text. A choice is sent as its number, because a model wrote its text, so it never counts as typed by the user: the run keeps its data class and trust and gains none (C-19). An answer is no approval (C-13).
- **Version 1.1.** `LOCAL_SINCE` names what 1.0 does not know. `hostd` leaves out such an event or field for an older client, and `hn` does not send such a request to an older `hostd` but says so. A client of version 1.0 does not hear of a question; the run waits until a newer one answers.

## Options considered

| Option                                          | Pros                                    | Cons                                                                   | Why not                                    |
| ----------------------------------------------- | --------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------ |
| Preview, then apply with its hash (chosen)      | The user agrees to exactly what happens | Two messages; a client could skip showing the preview                  | —                                          |
| One request, and the client shows what changes  | Simpler                                 | Every client has to read rules like `hostd` does, and can get it wrong | The answer must come from what enforces it |
| An approval in the Approvals inbox              | One place for every decision            | Approvals belong to a run and its call; here there is neither          | Would need a second kind of approval       |
| A file in the data directory that `hostd` reads | No contract needed                      | No preview, no event, and state that replay does not know              | The registry is the only place for objects |
| All registry kinds                              | One way for everything                  | Hooks, tools and MCP servers need checks that do not exist yet         | Added one by one, each with its check      |

## Consequences

- **Easier:** `hn`, the tray and the desktop UI use the same requests for rules, agents, questions and the budget.
- **Harder:** `hostd` must compare rule sets and say what differs, also for tools that it does not know yet.
- **Debt accepted:** any program that runs as the user outside a jail can send both steps without asking anybody, and so remove a rule or add an agent. ADR-0046 already accepts this for approvals. The defaults stay in force, but a `deny` or `ask` rule of the user is no protection against such a program.
- **Follow-up:** WS02-P4-01 (rules), WS02-P4-04 (questions), WS02-P4-06 (agents), WS02-P2-05 (budget). Until then `hostd` answers the new requests with an internal error.

## Revisit when

A client on another machine uses this contract, or packs written by the pack-architect are to be activated this way.

## Links

[05-registry](../architecture/05-registry.md) · [04-tools-permissions-hooks](../architecture/04-tools-permissions-hooks.md) · [ADR-0038](README.md#adr-0038) · [ADR-0046](0046-local-clients-on-a-socket-in-the-data-directory.md) · [ADR-0047](README.md#adr-0047)
