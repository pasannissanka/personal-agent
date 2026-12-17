---

id: ADR-0007
title: Ship specifications, not use cases, via a 14-kind runtime registry
status: Accepted
date: 2026-12-17
deciders: [maintainer]
source: Implementation doc › Runtime registry; Decision log (Domain logic); Agent harness doc › Renames (registry kinds)
supersedes: []
constraints: [C-15, C-17]
tags: [registry, packs]
---

# ADR-0007: Ship specifications, not use cases, via a 14-kind runtime registry

## Context

Day planning, work, social, travel and finance each need their own entities, agents, rules and screens. Hard-coding them means one release per domain and an app per life area. The product goal is one core that serves any life area, with domains authored at runtime by the pack-architect and approved by the user.

## Decision

The app ships only specifications (core data model with traits, registry object formats, the UI component catalog, core tools, permission rules, built-in engines); every domain is a set of **registry objects** registered at runtime.

- 14 kinds. Harness plane: `pack`, `agent`, `skill`, `tool`, `hook`, `permission`, `mcp_server`, `memory`, `trigger`. Data plane: `entity_type`, `lens`, `query`, `engine`, `surface`.
- Lifecycle: draft → validated → shadow → active → deprecated → retired. Objects are content-addressed, semver-versioned, and record who authored them (vendor, pack-architect, user).
- Event-sourced: rollback re-activates the previous version and re-projects.
- User data migrates only through declarative lenses, shadow-run and shown as a diff first (C-17); never through agent-written code (C-15).
- Reference packs (`specs/fixtures/packs/{day-planner,work-todos}`) are test and eval fixtures, never bundled.

## Options considered

| Option                                                        | Pros                                                                      | Cons                                                      | Why not                       |
| ------------------------------------------------------------- | ------------------------------------------------------------------------- | --------------------------------------------------------- | ----------------------------- |
| Runtime registry of packs, agents, queries, surfaces (chosen) | The app ships specs; agents build use cases; one data model links domains | Validator and activation pipeline are large up-front work | —                             |
| Hard-coded domain packs                                       | Faster first demo                                                         | Release per domain; no user-specific domains              | Contradicts the product shape |

## Consequences

- **Easier:** new domains without a release; per-kind validation and approval rules.
- **Harder:** the validator, shadow activation and capability-diff cards must exist before any domain works (phase 4).
- **Follow-up:** registry schemas in `@hn/spec-schema` (WS01); state machine in `apps/host/src/registry` (WS02).

## Revisit when

A domain cannot be expressed with the 14 kinds without code, or third-party packs (v2) need a new kind.

## Links

[05-registry](../architecture/05-registry.md) · [06-data-model](../architecture/06-data-model.md) · [ADR-0008](0008-traits-for-entity-extension.md) · [ADR-0015](0015-no-runtime-minted-capabilities.md) · [ADR-0016](0016-pack-uses-claude-code-plugin-layout.md)
