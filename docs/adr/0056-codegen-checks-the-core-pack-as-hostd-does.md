---
id: ADR-0056
title: Let codegen check the core pack with the validator and the lint of hostd
status: Proposed
date: 2026-12-30
deciders: [maintainer]
source: WS05-P3-01
supersedes: []
constraints: [C-18, C-24, C-30]
tags: [codegen, boundaries, surfaces]
decision: tools/codegen may import @hn/validate and @hn/spec-runtime, so that it refuses a query or a surface of the core pack that hostd would not put in force.
---

# ADR-0056: Let codegen check the core pack with the validator and the lint of hostd

## Context

The core pack now brings queries and a surface. hostd checks them at every start, and a start fails when one is refused. The host has no pack parser (C-30), so the pack reaches it as JSON that `tools/codegen` writes ([ADR-0016](0016-pack-uses-claude-code-plugin-layout.md)). A mistake in the pack should stop there, and not on the node of a user. The checks are in `@hn/validate` and `@hn/spec-runtime`, which codegen could not import.

## Decision

`tools/codegen` may import `@hn/validate` and `@hn/spec-runtime`, through their public entries.

- It uses them only to check what it is about to write.
- Both are shared packages that import only `@hn/spec-schema`, so there is no cycle and nothing generated is needed first.
- No other zone or package gets a new import.

## Options considered

| Option                             | Pros                              | Cons                                                       | Why not                                 |
| ---------------------------------- | --------------------------------- | ---------------------------------------------------------- | --------------------------------------- |
| Import both in codegen (chosen)    | The same checks as hostd, no copy | A mistake in the pack also stops the other generated files | —                                       |
| Check only in a test of the host   | No new import                     | Codegen writes a pack that hostd refuses                   | The mistake is found late, or by a user |
| Write a second lint inside codegen | No new import                     | Two sets of rules that drift apart                         | Would let through what hostd refuses    |

## Consequences

- **Easier:** a wrong pointer, query or command in the core pack fails `pnpm specs:gen`, with the file and the place.
- **Harder:** a change of the spec `query` or `surface` that the core pack does not fit stops codegen until the pack is changed too.
- **Debt accepted:** the rule that a surface gives its queries no arguments is written in hostd and in codegen, until queries take some.
- **Follow-up:** a check that a query or surface of the core pack never changes without a new version. hostd refuses to start on that.

## Revisit when

Codegen needs a third package for its checks, or packs of other authors bring surfaces.

## Links

[12-repo-and-boundaries](../architecture/12-repo-and-boundaries.md), [05-registry](../architecture/05-registry.md), [C-24](../../CONSTRAINTS.md#c-24), [C-30](../../CONSTRAINTS.md#c-30)
