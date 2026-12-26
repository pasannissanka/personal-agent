---
id: ADR-0049
title: Name the spec of an agent's answer, and let hostd check the answer
status: Proposed
date: 2026-12-26
deciders: [maintainer]
source: WS01-P4-01
supersedes: []
constraints: [C-04, C-11, C-13, C-15, C-18, C-29]
tags: [agents, contracts, registry]
decision: An agent's outputSchema is the name of a spec that ships with the app, never a schema of its own. hostd checks the answer against that spec. Every domain uses the same Proposal, a typed list of changes to the core entities.
---

# ADR-0049: Name the spec of an agent's answer, and let hostd check the answer

## Context

Agents that the user or the pack-architect writes will return typed answers. The architecture calls `outputSchema` a JSON Schema, while the pack files hold a name such as `core.TurnResult` or `day-planner.Proposal`, and none of these is defined (OQ-12). A schema that arrives with an agent is untrusted input: hostd would have to compile it, and each approval card would have to explain an unknown shape. A model wrote the answer, so somebody has to check it, and agentd is not trusted to.

## Decision

`outputSchema` names a spec of `@hn/spec-schema`, and hostd checks the answer against it.

- **Names.** `core.Proposal` and `core.TurnResult` exist now. A name is `core.` and a word; the agent's spec checks that form, and `validateAgent` refuses a name without a spec. A new name needs a new spec and a release of the app. Without `outputSchema` the answer is plain text.
- **One Proposal for all domains.** It is a summary and a list of changes: create, update or delete one core entity, each with a reason and the ids it rests on. The fields are those of the entity, without the ones that hostd sets (id, data class, trust, provenance, times). There is no place for code, a query or a tool call.
- **Who checks.** hostd, with `validateOutput`, before anybody uses the answer. agentd may run the same check earlier to save a turn, but that proves nothing. hostd limits the bytes of the answer first. The agent gets the paths of the errors, with the names of unknown entity fields, once and may try again; then the run fails.
- **What a valid answer means.** Only that its form is right. hostd still checks that each id exists, and sets the risk itself. The content stays untrusted, and a Proposal changes nothing until the user approves it through `propose`.
- **The main agent** may answer in plain text. hostd reads that as a `core.TurnResult` with that `text` and no ids, so that a small model need not write JSON to talk to the user.
- **The agent's body** is a spec too, `agent-definition`. The registry object holds version, author and state, so the body does not. Only an agent of the vendor may list `run_subagent`.
- **`promptClass`** says how private the prompt and the description are. It is only what the author says. hostd takes the stricter of it and the mark of the run that wrote the object, so an agent cannot carry private text to a cloud model in the prompt of another. For the user's own agent the user confirms the class with the prompt in view. Without a class, both count as `local_only`.

## Options considered

| Option                                       | Pros                                                              | Cons                                                                                               | Why not                                          |
| -------------------------------------------- | ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| A name of a shipped spec (chosen)            | One check for all agents; the approval card knows what it shows   | An agent cannot invent a new kind of answer                                                        | —                                                |
| A JSON Schema in the agent's body            | Any shape                                                         | hostd compiles untrusted schemas; nothing can act on or explain an unknown shape                   | Risk without a use                               |
| A Proposal for each pack                     | Only the types of its domain                                      | The same changes defined many times; each needs its own approval text                              | The entities are shared by all packs (ADR-0008)  |
| agentd checks                                | hostd does less                                                   | agentd is jailed because it is not trusted                                                         | The check would prove nothing                    |
| All fields of each entity in the JSON Schema | Validators outside TypeScript check them; the model sees each one | 50 KB, which is more than a small local model can read. The schema is to be the input of `propose` | The check runs in Zod, named under `x-hn-refine` |

## Consequences

- **Easier:** hostd, the CLI and later the clients need one way to show and apply what any agent proposes.
- **Harder:** the JSON Schema of a Proposal does not list the fields of each type. The model learns them from the description of `propose` (WS01-P4-02) and from the errors.
- **Debt accepted:** a Proposal covers only the core entities, not types that a pack adds. A change cannot name a record that another change of the same Proposal creates; that takes a second Proposal.
- **Debt accepted:** the shipped agents still have `role`, `status` and a second author in their bodies, and `core.PackDraft` has no spec. So hostd can use `validateAgent` only for agents that did not come with the app until those are cleaned up and WS05-P4 defines the draft.
- **Follow-up:** WS02-P4-03 decides whether some fields, such as a document's `body_ref`, need more than the user's yes. It gives a new record a class no less strict than the mark of the run that proposed it. WS02-P4-06 uses `validateAgent` with the author that hostd knows. WS04-P4-03 checks the answers of subagents. WS05-P4-01 changes `day-planner.Proposal` in the reference pack to `core.Proposal`.

## Revisit when

An agent needs to return something that is neither text nor a change to an entity, or packs can add entity types.

## Links

[02-harness](../architecture/02-harness.md) · [ADR-0007](0007-ship-specs-not-use-cases.md) · [ADR-0008](0008-traits-for-entity-extension.md) · [ADR-0021](0021-engines-decide-llms-explain.md) · [ADR-0044](0044-runs-carry-their-agent-definition.md) · [open questions](../plan/open-questions.md)
