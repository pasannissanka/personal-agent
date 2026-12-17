---

id: ADR-0028
title: Choose the expression language for declarative pack logic
status: Proposed
date: 2026-12-17
deciders: [maintainer]
source: Implementation doc › Open questions (pack logic language); Agent runtime (pack-architect)
supersedes: []
constraints: [C-05, C-12, C-15]
tags: [packs, rules, hooks]
---

# ADR-0028: Choose the expression language for declarative pack logic

> **Proposed. Decide before phase 4**, where CEL pack rules and the pack-architect are deliverables.

## Context

Pack logic in v1 is declarative ([ADR-0015](0015-no-runtime-minted-capabilities.md)): rules, conditions in composite pack tools, and hooks. The registry table already names CEL for hooks, evaluated in the host and allowed only to tighten (C-12). The plan leaves open whether pack logic uses CEL or a smaller expression set. Whatever evaluator is chosen runs inside `hostd`, so it becomes a host dependency under the allowlist (C-05).

## Decision

_Open._ Candidates are compared below; the chosen language must type-check before activation, be deterministic, run only in the host, and express no I/O or code (C-15).

## Options considered

| Option                                                                  | Pros                                                     | Cons                                                              | Why not       |
| ----------------------------------------------------------------------- | -------------------------------------------------------- | ----------------------------------------------------------------- | ------------- |
| CEL for all pack logic and hooks                                        | Type-checkable; one language with hooks; known semantics | An evaluator dependency in the host's audited list                | — (candidate) |
| A smaller fixed expression set (formatters, comparators, boolean logic) | Smallest surface; like `surface/1` expressions           | May not express real pack rules; second language beside CEL hooks | — (candidate) |
| WASM engines                                                            | Fully general                                            | Capability-less WASM is a v2 item                                 | Not in v1     |

## Consequences

- To be written when decided: host dependency entry, validator type-check rules, pack-architect prompt rules.

## Revisit when

Phase 3 exit at the latest; earlier if reference packs need rules the smaller set cannot express.

## Links

[04-tools-permissions-hooks](../architecture/04-tools-permissions-hooks.md) · [05-registry](../architecture/05-registry.md) · [open questions](../plan/open-questions.md)
