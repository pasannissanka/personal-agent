---

id: ADR-0008
title: Extend entities through traits
status: Accepted
date: 2026-12-17
deciders: [maintainer]
source: Implementation doc › Runtime registry (traits); Decision log (Extension model)
supersedes: []
constraints: [C-17]
tags: [data-model, registry]
---

# ADR-0008: Extend entities through traits

## Context

Agents will invent entity types at runtime (a "content idea", a "visa document"). The main agent, the engines and the generic UI must still work with types they have never seen. Free-form schemas would leave each new type opaque to everything except the pack that made it.

## Decision

Every `entity_type` an agent registers implements at least one shipped **trait**.

- Traits: `Timed` (start, end, recurrence), `Actionable` (status, due, effort), `Monetary` (amount, currency, account), `Located`, `Measurable`, `Authored`, `Participatory`.
- The core entity types are closed; extension happens through new types or extensions of core types, validated for schema and trait conformance.
- A purely additive `entity_type` activates automatically; changes to existing data go through lenses (C-17).

## Options considered

| Option                   | Pros                                                     | Cons                                    | Why not                    |
| ------------------------ | -------------------------------------------------------- | --------------------------------------- | -------------------------- |
| Traits required (chosen) | Engines, main agent and generic UI handle invented types | Trait set must be right early           | —                          |
| Free schemas             | Maximum flexibility                                      | Every new type opaque to engines and UI | Breaks cross-pack planning |

## Consequences

- **Easier:** cross-pack planning (a trip moves gym days) and generic surfaces over any `Timed` or `Monetary` type.
- **Harder:** adding a trait later is a spec change with migration.

## Revisit when

A golden intent cannot be modelled without a new trait.

## Links

[06-data-model](../architecture/06-data-model.md) · [05-registry](../architecture/05-registry.md) · [ADR-0007](0007-ship-specs-not-use-cases.md)
