---

id: ADR-0038
title: Store registry changes as submitted and state-changed events, with one active version per object
status: Proposed
date: 2026-12-23
deciders: [maintainer]
source: WS02-P1-05
supersedes: []
constraints: [C-14, C-15, C-17, C-30]
tags: [registry, event-log, security]
decision: A registry object is submitted once per version and never changes; only its state does, along a fixed table. One version per object is active, and an object whose body the host cannot check never leaves draft.
---

# ADR-0038: Store registry changes as submitted and state-changed events, with one active version per object

## Context

[ADR-0007](0007-ship-specs-not-use-cases.md) gives registry objects six states and says that every change is an event. It leaves open which moves between the states are legal, what the events hold, what rollback does and who may do what. Stored events are never rewritten ([ADR-0036](0036-entity-events-and-arrival-order.md)), so a loose rule cannot be tightened after the first release, while a strict one can be loosened. Object bodies have no schema until P4.

## Decision

The registry is a projection of two kinds of event, and it refuses everything it cannot check.

- **Events.** `registry_object.submitted` holds the whole object, always as a draft; the event's id becomes the object's reference. `registry_object.state_changed` holds the new state.
- **A version is one content for good.** An object is its kind, pack and id. Each author numbers its versions separately, so nobody can use up another's numbers. A repair is a new version, and a retired version is not used again.
- **Moves.** `draft` → `validated` → `shadow` → `active` → `deprecated` → `retired`. The first three can also go straight to `retired`, and `deprecated` can go back to `active`, which is the rollback. Nothing leaves `retired`.
- **One active version.** Only `active` objects are in force. Activating a version deprecates the active one in the same transaction.
- **Checks before each move forward.** The host checks the body before `validated`, `shadow` and `active`, on a rollback too. A kind without a body check stays in `draft`, which until P4 means every kind.
- **Who.** The author comes from the caller that the host authenticated, never from the object. An agent can submit but not change a state. The pack `core` is the vendor's. Any other pack belongs to the vendor or to the others, whoever has an `active` or `deprecated` object in it, and the other side can neither add to it nor activate anything in it. The same holds for each object without a pack. Drafts and retired objects own nothing.
- **Content hash.** SHA-256 over the object without `state` and `content_hash`, as canonical JSON (RFC 8785). It covers the author, so a false author does not match.
- **Tool names.** A tool whose `pack__<pack>__<id>` is longer than 64 characters is refused, never shortened. Two MCP servers with one id cannot both be in force, because the pack is not part of `mcp__<server>__<tool>`.

## Options considered

| Option                                           | Pros                                  | Cons                                                                | Why not                                           |
| ------------------------------------------------ | ------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------- |
| One content per version, fixed moves (chosen)    | What was approved cannot change later | A repair needs a new version number                                 | —                                                 |
| Replace a draft's content under the same version | Repairs keep the number               | A version means different things at different times                 | Can be allowed later, and could not be taken back |
| One event kind per state                         | Reads well in the log                 | Six kinds with the same rules                                       | One `state` field says the same                   |
| Accept objects with unchecked bodies             | Objects could be activated before P4  | An unknown body would be in force                                   | Breaks C-30, and nothing needs it yet             |
| Shorten long tool names with a hash              | No limit on names                     | Two names for one tool, and rules that match on names could miss it | An author can choose a shorter id                 |

## Consequences

- **Easier:** permissions, hooks and dispatch read one list of active objects. Rollback is an ordinary move.
- **Harder:** whoever produces registry objects has to compute the same hash.
- **Debt accepted:** retired versions and their events stay in the log.
- **Limits:** the registry does not ask for approval. Its caller must have it before it activates an object. Body checks run in `Registry`, not on replay, because a newer check must not make the log unreadable; so state changes have to go through `Registry`. Two authors can use one version number, so an approval names an object by its reference and shows the author. A retired version of `core` comes back only as a newer version, so the caller must not retire the last one.
- **Follow-up:** body checks per kind, the shadow run and the capability-diff card (WS02 P4); the core pack needs body checks for its own kinds before it can be loaded.

## Revisit when

The pack-architect's repairs use up version numbers in a way that confuses users, or a second node may submit objects.

## Links

[05-registry](../architecture/05-registry.md) · [04-tools-permissions-hooks](../architecture/04-tools-permissions-hooks.md) · [C-14](../../CONSTRAINTS.md#c-14) · [C-30](../../CONSTRAINTS.md#c-30)
