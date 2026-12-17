---

id: ADR-0012
title: Sync with a single leader and signed 48-hour bundles
status: Accepted
date: 2026-12-17
deciders: [maintainer]
source: Overview doc › Sync, offline behaviour and reliability; Decision log (Sync, Offline mode)
supersedes: []
constraints: [C-04, C-22]
tags: [sync, offline, clients]
---

# ADR-0012: Sync with a single leader and signed 48-hour bundles

## Context

The home computer often sleeps (a closed Mac lid and Windows Modern Standby block scheduled wakes), yet the phone must show today's plan at 06:00. Plans come from one solver over all packs, so multiple writers planning independently would conflict. Restricted data must not be copied to phones.

## Decision

The node is the **single leader**: it is the only planner, and it computes ahead into a signed bundle per device.

- The phone holds a signed 48-hour plan bundle, an outline of days 3 to 7, an offline capture log and a command outbox.
- Phones write facts (logs append-only, task status only moves forward) and plan overlays, replayed by the node as intents and re-solved. Web sends online commands only.
- Commands carry a ULID and a hybrid logical clock, so replays are idempotent and ordered.
- Surfaces resolve into windowed slices and pre-resolved widget snapshots with an "as of" time; bundles are verified before use (C-22).
- After 36 hours asleep the phone warns; after 48 hours only a skeleton plan remains.

## Options considered

| Option                                                      | Pros                                      | Cons                                     | Why not                 |
| ----------------------------------------------------------- | ----------------------------------------- | ---------------------------------------- | ----------------------- |
| Single leader, 48-hour bundles, facts and overlays (chosen) | One planner; no restricted data on phones | Node must compute ahead                  | —                       |
| CRDT sync                                                   | Multi-writer, offline-first               | Merges plans that must be solved jointly | One planner is required |

## Consequences

- **Easier:** deterministic plans; conflict rules are simple per writer.
- **Harder:** bundle building and the offline renderer are on the M3 critical path.

## Revisit when

The v2 standby tier proposes plans while the node sleeps (proposals are replayed by the node on wake).

## Links

[10-transport-and-sync](../architecture/10-transport-and-sync.md) · [09-generated-ui](../architecture/09-generated-ui.md) · [ADR-0011](0011-self-hosted-node-blind-relay.md)
