---

id: ADR-0023
title: Use one monorepo with pnpm catalog, Turbo, Cargo, mise, lefthook and source packages
status: Accepted
date: 2026-12-17
deciders: [maintainer]
source: Implementation doc › Monorepo layout; Local development; council round 1 (Architect, Operator)
supersedes: []
constraints: [C-18, C-24, C-25]
tags: [repo, tooling]
---

# ADR-0023: Use one monorepo with pnpm catalog, Turbo, Cargo, mise, lefthook and source packages

## Context

About 30 TypeScript workspaces and three Rust crates share one contract source and must stay in step. A solo developer and coding agents need `pnpm install` and `pnpm typecheck` to pass on an empty repo without a build step, toolchains pinned in one place, and the same checks locally and in CI. Duplicate React Native copies break Expo.

## Decision

One repository: **pnpm workspaces** with a strict `catalog:`, **Turborepo** for TS tasks, a small **Cargo** workspace beside it, **mise** for toolchains, **lefthook** for git hooks.

- Packages are **source packages**: `exports: {".": "./src/index.ts"}`, no build step, no TS project references. Root `tsconfig.json` is a solution file; zone presets live in `@hn/config` (`tsconfig/{base,lib,bun,node,client,worker}.json`); `biome.json` at the root.
- The catalog pins TypeScript, Zod, Vitest and the React/React Native/Expo set (Expo's versions), so there is never a duplicate React Native. `onlyBuiltDependencies` allowlists install scripts (C-25).
- Cargo members: `crates/hn-specs`, `crates/hn-jail`, `crates/engined`; `apps/desktop/src-tauri` joins in P2. Rust is pinned only in `rust-toolchain.toml`.
- Runtimes: Node ≥24 (type stripping) for `tools/*`; Bun for `apps/host` and agentd ([ADR-0003](0003-host-typescript-on-bun.md)).
- `pnpm verify` is the definition of done and what CI runs; `pnpm verify:fast` covers affected packages. Trust-zone import boundaries are enforced by dependency-cruiser (C-24).

## Options considered

| Option                                          | Pros                                                                        | Cons                                                       | Why not                           |
| ----------------------------------------------- | --------------------------------------------------------------------------- | ---------------------------------------------------------- | --------------------------------- |
| Source packages, no project references (chosen) | Bun, Metro, Wrangler and Vitest consume TS source; typecheck needs no build | Each package typechecks its sources' imports               | —                                 |
| Built packages with TS project references       | Incremental builds                                                          | Build graph and stale-declaration bugs across ~30 packages | Overhead for a solo developer     |
| Root `tsconfig.base.json`                       | Familiar                                                                    | Second place for presets                                   | Presets live in `@hn/config` only |
| Tauri crate in the workspace from day one       | One `cargo check`                                                           | About 400 crates per check before P2 needs it              | Joins in P2                       |

## Consequences

- **Easier:** one command for humans, agents and CI; Renovate can update catalog, mise, Cargo and actions.
- **Harder:** Expo on pnpm's isolated linker must be verified in P3; a hoisted linker may be needed for the client only.

## Revisit when

A package needs a build step (for example, a published SDK), or Turbo's affected detection proves unreliable.

## Links

[12-repo-and-boundaries](../architecture/12-repo-and-boundaries.md) · [dev setup](../guides/dev-setup.md) · [add a package](../guides/add-a-package.md) · [ADR-0031](0031-repo-guardrails.md)
