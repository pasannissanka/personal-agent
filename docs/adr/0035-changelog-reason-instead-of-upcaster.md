---

id: ADR-0035
title: Accept a changelog reason instead of an upcaster until schema 1.0
status: Accepted
date: 2026-12-23
deciders: [maintainer]
source: WS01-P1-01
supersedes: []
constraints: [C-17, C-18]
tags: [specs, versioning]
decision: Until schema 1.0, a breaking spec change may state in specs/CHANGELOG.md why it has no upcaster; the version bump and old fixtures stay required.
---

# ADR-0035: Accept a changelog reason instead of an upcaster until schema 1.0

## Context

[ADR-0009](0009-zod-to-committed-json-schema.md) asks for a migration in `specs/migrations` with every incompatible spec change. Nothing has been released, so no stored document uses an old version. Some specs, such as IPC frames, are never stored at all. An upcaster for them would never run, and for IPC v1 it would have to invent values that a v0 frame does not have.

## Decision

Until schema 1.0 (WS01-P6), a breaking spec change may give a reason in `specs/CHANGELOG.md` instead of an upcaster. This narrows that one clause of ADR-0009; the rest of it stands.

- The new changelog line names the spec in backticks and says "No upcaster" and why.
- The new version and the old fixtures are still required.
- A spec whose documents a released build has stored needs an upcaster, whatever the changelog says. User data still migrates only through lenses (C-17).
- `schema-compat check` enforces that the line exists. A reviewer judges the reason.

## Options considered

| Option                                 | Pros                                  | Cons                                        | Why not                                  |
| -------------------------------------- | ------------------------------------- | ------------------------------------------- | ---------------------------------------- |
| Reason or upcaster, until 1.0 (chosen) | No dead code; the choice is on record | A weak reason can pass the check            | —                                        |
| Always an upcaster                     | One rule, fully checked by a tool     | Code that never runs, with invented values  | Cost without protection before a release |
| No rule until 1.0                      | Least work                            | Breaking changes go unnoticed between zones | Loses what `schema-compat` is for        |

## Consequences

- **Easier:** contracts can still change quickly before the first release.
- **Harder:** reviewers must read the reason.
- **Debt accepted:** the tool cannot tell whether a document of the old version is stored somewhere. Follow-up: WS01-P6 removes the exception from `schema-compat`.

## Revisit when

Schema 1.0 is frozen, or the first release stores documents, whichever comes first.

## Links

- [Contracts](../architecture/11-contracts.md), [change-a-spec](../guides/change-a-spec.md)
