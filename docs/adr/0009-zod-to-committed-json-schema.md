---

id: ADR-0009
title: Write contracts in Zod 4 and commit the generated JSON Schema
status: Accepted
date: 2026-12-17
deciders: [maintainer]
source: Implementation doc › Monorepo layout and schema pipeline; council round 1 (Architect)
supersedes: []
constraints: [C-18]
tags: [contracts, specs, codegen]
---

# ADR-0009: Write contracts in Zod 4 and commit the generated JSON Schema

## Context

The data model, registry objects, surfaces, IPC and the client protocol are shared by TypeScript (host, agentd, clients) and Rust (`hn-jail`, `engined`). Hand-kept copies drift. Generated code that is not committed makes `cargo check` and `pnpm typecheck` depend on running codegen first.

## Decision

Every contract is written once in Zod 4 in `packages/spec-schema`; `pnpm specs:gen` emits JSON Schema 2020-12 into `specs/dist`, which is committed and is the **validator of record** for both languages.

- TypeScript types are `z.infer` from the Zod source; no generated TS.
- Rust types are typify output committed in `crates/hn-specs/src/generated/`; no `build.rs`.
- `specs:check` regenerates and diffs both outputs; `spec-lint` rejects constructs that generate badly (such as unrestricted `anyOf`); `schema-compat` rejects incompatible changes without a version bump and a migration in `specs/migrations`.
- `specs/dist` and generated Rust are written only by `specs:gen`; `spec-schema` imports only `zod` (C-18).
- Each spec version has valid and invalid fixtures in `specs/fixtures`.

## Options considered

| Option                                                              | Pros                                                           | Cons                                              | Why not                            |
| ------------------------------------------------------------------- | -------------------------------------------------------------- | ------------------------------------------------- | ---------------------------------- |
| Zod 4 → committed JSON Schema; `z.infer`; committed typify (chosen) | One source; reviewable diffs; no codegen step before typecheck | Drift check needed in CI                          | —                                  |
| Hand-written JSON Schema                                            | Language-neutral source                                        | Worse authoring ergonomics; TS types still needed | More drift                         |
| Generated TS types and `build.rs` typify                            | No committed generated code                                    | Build depends on spec state; two drift paths      | Fails "typecheck on an empty repo" |

## Consequences

- **Easier:** one drift check; contract diffs visible in PRs; agents cannot hand-edit generated files (deny rules and `repo-guard generated`).
- **Harder:** every spec change follows the `spec-change` procedure (fixtures, compat, bump).

## Revisit when

Zod's JSON Schema output cannot express a needed construct, or typify output becomes unreviewable.

## Links

[11-contracts](../architecture/11-contracts.md) · [change a spec](../guides/change-a-spec.md) · [ADR-0023](0023-monorepo-tooling.md)
