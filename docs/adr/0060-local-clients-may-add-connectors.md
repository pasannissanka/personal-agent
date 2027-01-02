---
id: ADR-0060
title: Let the user add and approve connectors from a local client
status: Accepted
date: 2027-01-02
deciders: [maintainer]
source: WS01-P5-02
supersedes: []
constraints: [C-02, C-04, C-09, C-13, C-16, C-21, C-29]
tags: [ipc, connectors, security]
decision: A local client may add, approve, remove and sign in to connectors, in the two steps of ADR-0050. hostd reads the server itself and takes only what the user has seen.
---

# ADR-0060: Let the user add and approve connectors from a local client

## Context

[ADR-0050](0050-local-clients-may-add-permission-rules-and-agents.md) lets a local client add rules and agents, and says that it can never add an MCP server, because the checks for that did not exist. They do now: a manifest states how private the answers are ([ADR-0057](0057-manifest-states-class-of-answers.md)), and hostd compares files and tools with what was approved ([C-16](../../CONSTRAINTS.md#c-16)). Only the user may add a connector or approve its changes, and the app and `hn` are the only places where the user can say so. (Numbers 0058 and 0059 are kept for two decisions of step A5 that are still to be written.)

## Decision

A local client may add, approve, remove and sign in to connectors, in the two steps of ADR-0050. This replaces that ADR's ban for MCP servers only. Hooks and tools stay banned, and the rest of ADR-0050 stays in force.

- **hostd reads the server itself.** `connector.preview` reaches it through the gateway, or starts a local one in the jail, and reads its tools. The client never says what a server offers. Nothing is in force before `connector.apply`.
- **The user agrees to all of it.** The preview has the address, the hosts, each tool with its risk and what the rules say to it, both data classes, the cloud models that may get the answers, and the hash of the files. `apply` carries the hash of all this. hostd reads the server again and refuses with `changed` when anything differs.
- **Changed files do not start by themselves.** After a change to the files of a local server, the user has to say that hostd may start them. They never get the stored secrets before the change is applied.
- **Secrets go in and never out.** The secrets of a local server and a client secret can only be written. A sign-in counts for one connector and exactly one address.
- **The server's words are marked.** They stand in fields of their own, and clients show them as plain text. A client shows the host of a sign-in address first, and never opens it through a shell.
- **Only the user.** These requests exist only in the local contract. No agent and no pack has them.

## Options considered

| Option                                              | Pros                                       | Cons                                                                          | Why not                            |
| --------------------------------------------------- | ------------------------------------------ | ----------------------------------------------------------------------------- | ---------------------------------- |
| Requests of their own, in two steps (chosen)        | One way for the app and `hn`; full preview | More in the contract; the preview already reaches the server                  | —                                  |
| `object.preview` and `object.apply` for this kind   | No new requests                            | The client would send the tools and the pin, and could say something untrue   | hostd must read the server itself  |
| Only `hn`, with hostd stopped, as `hn setup` did it | No change to the contract                  | Needs a terminal; cannot approve a suspended connector without stopping hostd | The app is where most users are    |
| Keep the ban                                        | Nothing new to protect                     | No user can ever add a connector                                              | Connectors are the goal of step A5 |

## Consequences

- **Easier:** the app and `hn` use the same requests, and a suspended connector can be approved while hostd runs.
- **Harder:** a preview is not free of effects: it reaches a server, or runs a local program in the jail, before the user has agreed to the result.
- **Debt accepted:** a program that runs as the user outside a jail can send both steps without asking anybody, and so add a connector. ADR-0046 and ADR-0050 accept the same for approvals, rules and agents. Such a connector still gets only what its manifest allows, and its calls go through the rules and approvals.
- **Follow-up:** `WS02-P5-01` (hostd answers the requests, and `hn connectors`), `WS02-P5-02` (sign-in). Until then hostd answers `unsupported`.

## Revisit when

A client on another machine uses this contract, or a pack should be able to bring a connector with it.

## Links

[08-integrations](../architecture/08-integrations.md), [11-contracts](../architecture/11-contracts.md), [ADR-0046](0046-local-clients-on-a-socket-in-the-data-directory.md), [ADR-0050](0050-local-clients-may-add-permission-rules-and-agents.md), [ADR-0055](0055-change-the-setup-over-the-local-endpoint.md), [ADR-0057](0057-manifest-states-class-of-answers.md)
