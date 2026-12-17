---

id: ADR-0027
title: Use Vitest by default, bun test for Bun-only code, jest-expo from P3
status: Proposed
date: 2026-12-17
deciders: [maintainer]
source: council round 1 (Craftsman, test strategy)
supersedes: []
constraints: []
tags: [testing, tooling]
---

# ADR-0027: Use Vitest by default, bun test for Bun-only code, jest-expo from P3

> **Proposed.** Vitest is in use from phase 0; the Bun and React Native parts are confirmed when the code that needs them lands (P1 host platform code, P3 Expo).

## Context

The repo mixes pure TypeScript libraries, a host that uses Bun-only APIs (`bun:sqlite`, `Bun.spawn`), React Native packages from phase 3, and Rust crates. One runner cannot load all of them. Stubs must ship a real test so `pnpm test` proves ESM, tsconfig and workspace resolution on an empty repo.

## Decision

- **Vitest** (on Node) for every pure TS package and for app logic; property tests with fast-check. Stubs ship `src/index.test.ts` asserting `PACKAGE_NAME`.
- **`bun test`** for code that touches Bun-only APIs, kept behind a `platform/` port in `apps/host` and named `*.bun.test.ts`.
- **jest-expo** from P3 for React Native packages (`apps/client`, `ui-catalog`, `spec-renderer`, `widgets`, `capabilities`), which stay thin; logic lives in pure packages such as `spec-runtime`.
- Rust: `cargo test`, with proptest for `engined`.
- Naming: `*.test.ts`, `*.prop.test.ts`, `*.int.test.ts`, `__golden__/` regenerated only by command.

## Options considered

| Option                                         | Pros                          | Cons                                                                                                   | Why not      |
| ---------------------------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------ | ------------ |
| Vitest + bun test + jest-expo by zone (chosen) | Each runner fits its platform | Three runner configs                                                                                   | —            |
| `bun test` everywhere                          | One runner                    | Weaker fit for React Native; agentd may run on Node ([ADR-0005](0005-openai-agents-sdk-behind-llm.md)) | Platform fit |
| Jest everywhere                                | One runner incl. RN           | Slower; ESM friction with source packages                                                              | Ergonomics   |

## Consequences

- **Easier:** fast unit tests on Node for most code; coding agents learn one default.
- **Harder:** coverage and reporting across three runners.

## Revisit when

Spike b moves agentd to Node, or Vitest gains reliable React Native support.

## Links

[testing conventions](../dev/testing.md) · [14-testing-and-evals](../architecture/14-testing-and-evals.md) · [ADR-0026](0026-eval-gating-and-recorded-responses.md)
