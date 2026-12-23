---

id: ADR-0036
title: Store entity changes as created, updated and deleted events, replayed in arrival order
status: Accepted
date: 2026-12-23
deciders: [maintainer]
source: WS02-P1-03
supersedes: []
constraints: [C-01, C-04, C-17]
tags: [data-model, event-log]
decision: The log keeps events in the order hostd accepted them; an entity changes only through its type's created, updated and deleted events, and an event that does not fit the state is refused.
---

# ADR-0036: Store entity changes as created, updated and deleted events, replayed in arrival order

## Context

The event log is the source of truth and entity tables are projections of it ([06](../architecture/06-data-model.md)). The `log-event` spec leaves open what an event's `kind` and `payload` mean, in which order events apply, and what happens to an event that makes no sense. Stored events are never rewritten, so these rules are hard to change after the first release.

## Decision

`hostd` appends events in the order it accepts them, and replay uses that order. An entity changes only through three kinds of event, named after its type.

- `<type>.created` holds the entity's fields. `<type>.updated` holds the fields that change, and `null` removes one. `<type>.deleted` has an empty payload, and its id is never used again for that type. The host fills in id, data class, trust, provenance and timestamps from the event itself; an update keeps the provenance of the creation.
- Projection runs in the same transaction as the append. An event is refused if it does not fit the state or gives an invalid entity, so replay never meets an event it cannot apply.
- An update can only make a row's data class stricter (C-04) and its trust lower. A task's status only moves forward.
- Appending an event again changes nothing. The same id with other content is refused.
- An event and a row are at most 256 KiB, and an event at most 64 levels deep, so replay always fits in memory.
- State is one `entity` table of canonical JSON. The state hash covers every state table in key order.

## Options considered

| Option                                | Pros                                                            | Cons                                                      | Why not                                                                        |
| ------------------------------------- | --------------------------------------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Arrival order (chosen)                | Fits a single leader (ADR-0012); appending never rewrites state | A late phone command wins over a newer change on the node | —                                                                              |
| Clock order                           | A late command lands where it belongs                           | A late event can make later, accepted events invalid      | Refusals would come after the fact                                             |
| Accept every event, skip bad ones     | Nothing is refused at the door                                  | Lost changes go unnoticed                                 | An error at the source is easier to fix                                        |
| One table per type with trait columns | Direct SQL on traits                                            | A migration for every new field, twelve tables to hash    | Generated columns and indexes can be added to `entity` when a query needs them |

## Consequences

- **Easier:** later modules add their own projector and get replay and the state hash with it.
- **Harder:** a producer has to handle a refusal, and changing an entity spec in a breaking way needs an upcaster once events are stored.
- **Debt accepted:** a deleted entity's events stay in the log, so real erasure needs its own design. A row's data class cannot be loosened, not even by the user; that needs its own event kind. The command outbox has to compare clocks before it appends, if late commands must not win.

## Revisit when

A second node may write, or replay takes longer than a restart should.

## Links

[06-data-model](../architecture/06-data-model.md) · [ADR-0012](0012-single-leader-sync-signed-bundles.md) · [ADR-0035](0035-changelog-reason-instead-of-upcaster.md)
