---
id: ADR-0057
title: Let a connector's manifest state how private its answers are
status: Accepted
date: 2027-01-02
deciders: [maintainer]
source: WS01-P5-01, OQ-17
supersedes: []
constraints: [C-04, C-14, C-16, C-19, C-21, C-29]
tags: [connectors, privacy, contracts]
decision: A connector's manifest states the data class of its answers in `data_out`, names each tool that may be offered, and can name the fields of an answer that may be used. hostd refuses a manifest without them and guesses nothing.
---

# ADR-0057: Let a connector's manifest state how private its answers are

## Context

`data_in` says what a connector may receive. Nothing says how private its answers are, so the client guesses: as private as what it may receive. A mail server that may receive only `shareable` words then gives `shareable` mail, which may go to a cloud model ([C-04](../../CONSTRAINTS.md#c-04)). The manifest has a risk for some tools but no list of the approved ones. And an answer often holds more than is needed: a calendar gives attendees and links with each event.

## Decision

A connector's manifest states the class of its answers in a new required field, `data_out`. A manifest without it is refused.

- **One class for the connector.** It counts for every answer and error text of its tools, and marks the run that reads them. It is never less private than the most private class in `data_in`, because a server can repeat what it was sent. Such a manifest is refused, not corrected.
- **The user decides it** when they add the connector. `pseudonymizable` is preselected, and the preview says where answers may then go and when to choose `local_only`, such as for a bank or other money matters. The choice is always written into the manifest: hostd itself has no default. No agent and no pack sets it, and the words of the server do not change it.
- **Only named tools.** `tools.approved` lists the tools by the server's own names, each with a risk if it differs from `default_risk`. hostd never offers any other tool of the server.
- **Fields, if wanted.** A tool can list `fields`, such as `/events/*/summary`, where `*` stands for each item of a list. Then only these simple values go on, and `data_out` is the class of what is left. An answer in another form is withheld as a whole, and of an error only the code goes on.
- **The registry body** of an `mcp_server` is the manifest and, for each approved tool, the name, description and arguments that the user approved. It names secrets and holds none ([C-21](../../CONSTRAINTS.md#c-21)). A server's words in it stay untrusted ([C-29](../../CONSTRAINTS.md#c-29)).

## Options considered

| Option                                          | Pros                                                                | Cons                                                                                       | Why not                                                                                                        |
| ----------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| One class per connector, and fields (chosen)    | One question for the user; easy to check                            | The most private tool sets the class for all                                               | —                                                                                                              |
| A class for each tool                           | A harmless tool stays harmless                                      | A question for each tool; a server can put private text into the answer of a harmless tool | More to get wrong, and hard to ask for in the app (maintainer, 2027-01-02). An optional field can add it later |
| A class from the content of each answer         | A bank statement and an advertisement in one mailbox are told apart | The text that is judged is untrusted, and can ask to be called harmless                    | Needs rules or a local model, and a decision of its own                                                        |
| `local_only` for every connector                | Nothing to ask, nothing leaks                                       | No cloud model could plan around a calendar                                                | Misses the goal of step A5                                                                                     |
| Keep the guess from `data_in`                   | No change                                                           | Mail from a server that receives little counts as harmless                                 | Breaks C-04                                                                                                    |
| Let a model or the server say how private it is | No question for the user                                            | Both read or write untrusted text                                                          | Untrusted text would decide about privacy                                                                      |

## Consequences

- **Easier:** the install preview can say in one sentence where answers may go. A calendar can be used without attendees, descriptions and links.
- **Harder:** the user has to judge the class. The preview has to help, with examples.
- **Limit:** a run that has read answers more private than `data_in` cannot call that server again, because its next call could carry them. For a calendar both are `pseudonymizable`. Mail is `local_only` in [privacy.md](../design/privacy.md) and needs the quarantined reader first. Whether some of it may become `pseudonymizable` is decided before the first mail connector, and not before names are replaced (`WS03-P5-01`).
- **Limit:** a field that stays, such as a title, can still hold a name (`WS03-P5-01`).
- **Contract:** `capability-manifest` gets version 1. Nobody has a manifest of version 0, so there is no upcaster.
- **Code outside the card's paths:** `apps/host/src/launcher` counts a running local server as private as its `data_in`. It has to take `data_out`, else a program beside it on Windows could get its data under a lower class. And `apps/host/src/harness/dispatch` has to tell the client how private the run was before the call, because it counts the class of the answers first. The maintainer allowed both.
- **Follow-up:** `WS06-P5-01` (pinning), `WS01-P5-02` and `WS02-P5-01` (preview and `hn connectors`), `WS06-P5-02` (calendar).

## Revisit when

A connector that people want has both harmless and private tools, and its one class makes the harmless ones useless.

## Links

[08-integrations](../architecture/08-integrations.md), [privacy](../design/privacy.md), [ADR-0006](../adr/README.md#adr-0006), [ADR-0018](../adr/README.md#adr-0018), [C-04](../../CONSTRAINTS.md#c-04), [C-16](../../CONSTRAINTS.md#c-16)
