---
id: ADR-0040
title: Store schedules as events, and fire once after a sleep for the latest missed slot
status: Proposed
date: 2026-12-23
deciders: [maintainer]
source: WS02-P1-11
supersedes: []
constraints: [C-01, C-04, C-17]
tags: [scheduler, event-log]
decision: A schedule fires at most once per slot. Slots missed while the machine slept give one firing, for the latest of them. Every next slot is stored in the event, so replay needs no clock and no time zone data.
---

# ADR-0040: Store schedules as events, and fire once after a sleep for the latest missed slot

## Context

The home computer often sleeps through scheduled times ([ADR-0012](0012-single-leader-sync-signed-bundles.md)). On waking, the node must know what it missed. Replaying the log must give the same state on every machine ([ADR-0036](0036-entity-events-and-arrival-order.md)), but the clock and the time zone data differ between machines and change over time.

## Decision

Schedules are a projection of three kinds of event, and a tick decides what is due.

- **Events.** `schedule.set` holds the name, the timing and the next slot; its id is the schedule's id, and it replaces an older schedule with the same name. `schedule.fired` holds the slot and the next slot. `schedule.removed` ends a schedule. All have trust `system` and are `local_only`.
- **Timings** are every so many minutes, or a time of day in an IANA time zone. A time that the clocks skip moves past the gap; a time that they show twice counts the first time only.
- **Missed slots** of one schedule give one firing, for the latest of them. The firing carries its slot, so the job can see how late it is and decide what is still worth doing.
- **Once.** The firing is on disk before the job starts. After a crash in between, the job waits for its next slot.
- **An unknown time zone** (a log restored on a machine with older data) stops only its own schedule; the host is told its id at each tick.
- **Replay** uses only the slots in the events. The code computes them when it writes the event, never when it reads one.

## Options considered

| Option                                    | Pros                            | Cons                                                       | Why not                                   |
| ----------------------------------------- | ------------------------------- | ---------------------------------------------------------- | ----------------------------------------- |
| One firing for the latest slot (chosen)   | One brief after a week of sleep | Jobs that need every slot must work out the gap            | —                                         |
| One firing per missed slot                | Nothing is skipped              | A burst of model calls on waking, most of them outdated    | Costs budget for results nobody reads     |
| Skip missed slots                         | Simplest                        | No morning brief when the computer wakes at 06:05          | Sleeping computers are the normal case    |
| Record the firing after the job succeeded | A crash never loses a firing    | A job that crashes the node runs again at every start      | Crash loop; the same work could run twice |
| Compute the next slot during replay       | Smaller events                  | New time zone data would change the state hash of old logs | Replay must be deterministic              |

## Consequences

- **Easier:** the host can set its own schedules at every start: the same timing again changes nothing and keeps a missed slot.
- **Harder:** a job that must not be lost needs its own record of what is finished.
- **Debt accepted:** when the clock was wrongly ahead and is set back, a schedule waits until its stored slot. When new time zone data moves a slot, one day can have both the old and the new one. Weekdays and one-time schedules are not supported; both can be added as new timings.
- **Follow-up:** hostd calls `tick` at least once a minute and adds `scheduleProjector` to its event log (WS02-P1-12). A schedule that a pack or an agent asks for needs the user's approval first (P4).

## Revisit when

A job needs every missed slot, or users ask for reminders at one point in time.

## Links

[06-data-model](../architecture/06-data-model.md) · [ADR-0036](0036-entity-events-and-arrival-order.md) · [ADR-0012](0012-single-leader-sync-signed-bundles.md)
