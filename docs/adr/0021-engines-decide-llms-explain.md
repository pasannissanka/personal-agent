---

id: ADR-0021
title: Let deterministic engines decide and LLMs interpret and explain
status: Accepted
date: 2026-12-17
deciders: [maintainer]
source: Overview doc › Coordinator and engines; Decision log (Deciding engine, Cross-pack conflicts)
supersedes: []
constraints: [C-06, C-08]
tags: [engines, planning]
---

# ADR-0021: Let deterministic engines decide and LLMs interpret and explain

## Context

Packs compete for the same day, budget and focus. LLM-made plans are not repeatable, are costly to recompute, and cannot explain themselves without another model call. A booked trip must move gym days, pause posting and check spending in one re-plan.

## Decision

LLMs turn goals and messages into typed constraints; **deterministic engines** place the result.

- Built-in engines: schedule solver (OR-Tools CP-SAT in `engined`), budget arithmetic, routing; called through the `solve` core tool; registered as `engine` objects.
- The main agent merges subagent Proposals and calls the engines; when no plan satisfies every rule, it asks the user which rule to relax.
- Each plan block stores its source and the solver's reason codes, so "why is gym at 4pm?" needs no LLM call.
- `engined` runs jailed with typed constraints only: no secrets, no network (C-06, C-08).

## Options considered

| Option                                              | Pros                            | Cons                                         | Why not             |
| --------------------------------------------------- | ------------------------------- | -------------------------------------------- | ------------------- |
| Engines decide, LLMs interpret and explain (chosen) | Predictable, explainable, cheap | Constraint types must be designed per domain | —                   |
| LLM plans                                           | Flexible                        | Non-deterministic, costly, unexplainable     | Fails repeatability |

## Consequences

- **Easier:** solver property tests (hard constraints hold, deterministic per seed); offline phone-side computation of simple alerts.
- **Harder:** new domains need constraint types the engines understand.

## Revisit when

WASM engines become safe to allow (v2).

## Links

[02-harness](../architecture/02-harness.md) · [06-data-model](../architecture/06-data-model.md) · [ADR-0004](0004-minimal-rust-surface.md)
