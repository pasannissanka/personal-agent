---

id: ADR-0027
title: Use Vitest by default, bun test for Bun-only code
status: Accepted
date: 2026-12-17
deciders: [maintainer]
source: council round 1 (Craftsman, test strategy)
supersedes: []
constraints: []
tags: [testing, tooling]
decision: Vitest by default, also for React Native packages with react-native-web; bun test for Bun-only code; no jest-expo.
---

# ADR-0027: Use Vitest by default, bun test for Bun-only code

> Vitest is in use from phase 0; the Bun part is in use since P1. The maintainer decided on Vitest for the Expo client too (OQ-16), and the first React Native components use it (`WS07-P3-02`). Accepted on 2026-12-28.

## Context

The repo mixes pure TypeScript libraries, a host that uses Bun-only APIs (`bun:sqlite`, `Bun.spawn`), React Native packages from phase 3, and Rust crates. One runner cannot load all of them. Stubs must ship a real test so `pnpm test` proves ESM, tsconfig and workspace resolution on an empty repo.

## Decision

- **Vitest** (on Node) for every pure TS package and for app logic; property tests with fast-check. Stubs ship `src/index.test.ts` asserting `PACKAGE_NAME`.
- **`bun test`** for code that touches Bun-only APIs, kept behind a `platform/` port in `apps/host` and named `*.bun.test.ts`.
- **Vitest** for React Native packages too (`apps/client`, `ui-catalog`, `spec-renderer`, `widgets`, `capabilities`). `react-native` is an alias of `react-native-web` there, and happy-dom is the DOM. These tests show what the web and the desktop draw, not what a phone draws; that needs a device or an emulator (`e2e/`). The packages stay thin; logic lives in pure packages such as `spec-runtime`.
- Rust: `cargo test`, with proptest for `engined`.
- Naming: `*.test.ts`, `*.prop.test.ts`, `*.int.test.ts`, `__golden__/` regenerated only by command.

## Options considered

| Option                              | Pros                                              | Cons                                                                                                   | Why not                               |
| ----------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------- |
| Vitest + bun test (chosen)          | One runner for all but Bun-only code              | The native side of React Native is not tested                                                          | —                                     |
| jest-expo for React Native packages | Loads the native side of React Native, with mocks | A third runner, and Jest beside Vitest                                                                 | Little gain while the web comes first |
| `bun test` everywhere               | One runner                                        | Weaker fit for React Native; agentd may run on Node ([ADR-0005](0005-openai-agents-sdk-behind-llm.md)) | Platform fit                          |
| Jest everywhere                     | One runner incl. RN                               | Slower; ESM friction with source packages                                                              | Ergonomics                            |

## Consequences

- **Easier:** fast unit tests on Node for most code; coding agents learn one default.
- **Harder:** coverage and reporting across two runners; faults that only a phone shows are found late.

## Revisit when

Spike b moves agentd to Node, or faults in the phone app get past these tests.

## Links

[testing conventions](../dev/testing.md) · [14-testing-and-evals](../architecture/14-testing-and-evals.md) · [ADR-0026](0026-eval-gating-and-recorded-responses.md)
