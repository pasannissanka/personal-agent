Status: target design (v1) · Implemented: — (stub)

# 12 — Repo and boundaries

One repository: pnpm workspaces with Turborepo for TypeScript, a small Cargo workspace for Rust. Every zone boundary is mechanical, and every rule carries the C-ID of the constraint it enforces. `.dependency-cruiser.cjs` is authoritative for imports; this file mirrors it.

## Zones

| Zone           | Meaning                                                  | Members                                                                                                           |
| -------------- | -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `trusted-host` | Privileged; secrets, DB, network                         | `apps/host`                                                                                                       |
| `runtime`      | Harness runtime; jailed, tokenless                       | `apps/agentd`, `harness-core`, `llm`, `pack-format`                                                               |
| `shared`       | Crosses host ↔ client; no platform APIs, no UI framework | `spec-schema`, `validate`, `protocol`, `spec-runtime`, `log`                                                      |
| `client`       | UI and device                                            | `apps/client`, `apps/desktop`, `spec-renderer`, `ui-catalog`, `tokens`, `widgets`, `client-store`, `capabilities` |
| `edge`         | Blind relay                                              | `apps/relay`                                                                                                      |
| `data`         | Non-code content packages                                | `packs/core`, `specs`                                                                                             |
| `dev`          | Tests, evals, tools, presets                             | `testkit`, `config`, `tools/*`, `evals`, `e2e`                                                                    |

## Package table

| Dir                    | npm name               | Zone         | Allowed `@hn` deps                                                                                                    | Phase-0 stub                                         |
| ---------------------- | ---------------------- | ------------ | --------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| apps/host              | @hn/host               | trusted-host | spec-schema, validate, protocol, spec-runtime, specs, log                                                             | `src/main.ts` + module dirs                          |
| apps/agentd            | @hn/agentd             | runtime      | harness-core, llm, pack-format, validate, spec-schema, log                                                            | `src/main.ts`, `src/{loop,host-socket,import}/`      |
| apps/client            | @hn/client             | client       | spec-renderer, ui-catalog, tokens, widgets, client-store, capabilities, protocol, spec-runtime, validate, spec-schema | `src/index.ts` (Expo arrives P3)                     |
| apps/desktop           | @hn/desktop            | client       | —                                                                                                                     | `src-tauri/` (crate `hn-desktop`), `bundle/`         |
| apps/relay             | @hn/relay              | edge         | protocol, spec-schema                                                                                                 | `src/index.ts`                                       |
| packs/core             | @hn/pack-core          | data         | —                                                                                                                     | `pack.json`, `HOME.md`, `agents/*.md`, `system/*.md` |
| specs                  | @hn/specs              | data         | —                                                                                                                     | `dist/`, `fixtures/`, `migrations/`, `CHANGELOG.md`  |
| packages/spec-schema   | @hn/spec-schema        | shared       | — (npm: `zod` only)                                                                                                   |                                                      |
| packages/validate      | @hn/validate           | shared       | spec-schema                                                                                                           |                                                      |
| packages/protocol      | @hn/protocol           | shared       | spec-schema                                                                                                           |                                                      |
| packages/spec-runtime  | @hn/spec-runtime       | shared       | spec-schema                                                                                                           |                                                      |
| packages/log           | @hn/log                | shared       | — (zero deps)                                                                                                         | structured logger + `Redacted<T>`                    |
| packages/harness-core  | @hn/harness-core       | runtime      | spec-schema, validate, llm, log                                                                                       |                                                      |
| packages/llm           | @hn/llm                | runtime      | spec-schema, log                                                                                                      |                                                      |
| packages/pack-format   | @hn/pack-format        | runtime      | spec-schema                                                                                                           | pure codec, no `node:`/`bun:` imports                |
| packages/spec-renderer | @hn/spec-renderer      | client       | spec-schema, spec-runtime, ui-catalog                                                                                 |                                                      |
| packages/ui-catalog    | @hn/ui-catalog         | client       | spec-schema, tokens                                                                                                   |                                                      |
| packages/tokens        | @hn/tokens             | client       | —                                                                                                                     |                                                      |
| packages/widgets       | @hn/widgets            | client       | spec-schema, tokens                                                                                                   |                                                      |
| packages/client-store  | @hn/client-store       | client       | spec-schema, spec-runtime, protocol                                                                                   |                                                      |
| packages/capabilities  | @hn/capabilities       | client       | spec-schema                                                                                                           |                                                      |
| packages/testkit       | @hn/testkit            | dev          | spec-schema, validate, protocol, llm, specs                                                                           |                                                      |
| packages/config        | @hn/config             | dev          | —                                                                                                                     | presets only                                         |
| tools/repo-guard       | @hn/repo-guard         | dev          | — (zero deps)                                                                                                         | real implementation                                  |
| tools/codegen          | @hn/tool-codegen       | dev          | spec-schema, specs, pack-format, pack-core                                                                            | `rust/`: crate hn-specs-gen (typify)                 |
| tools/spec-lint        | @hn/tool-spec-lint     | dev          | specs                                                                                                                 |                                                      |
| tools/schema-compat    | @hn/tool-schema-compat | dev          | specs                                                                                                                 |                                                      |
| tools/egress-audit     | @hn/tool-egress-audit  | dev          | spec-schema                                                                                                           |                                                      |
| tools/gh-bootstrap     | @hn/tool-gh-bootstrap  | dev          | —                                                                                                                     | real implementation                                  |
| evals                  | @hn/evals              | dev          | harness-core, llm, testkit, validate, specs                                                                           |                                                      |
| e2e                    | @hn/e2e                | dev          | testkit                                                                                                               | README + package.json until P3                       |

Every package may additionally use `@hn/testkit` in tests and `@hn/config` in tool config files.

**Cargo workspace members:** `crates/hn-specs` (committed typify output), `crates/hn-jail` (sandbox launcher), `crates/engined` (`cp_sat` behind feature `cpsat`, off by default so `cargo check` needs no OR-Tools), `tools/codegen/rust` (`hn-specs-gen`, zone dev: the typify generator `pnpm specs:gen` runs; build-time only, never a dependency of another crate; covered by `tools/codegen/AGENTS.md`). `apps/desktop/src-tauri` (`hn-desktop`, the Tauri app behind feature `app`, off by default so `cargo check` needs no WebKitGTK; uses `hn-specs`), `apps/desktop/service/windows` (`hn-starter`, which starts hostd on Windows, ADR-0054).

## apps/host layout

```
apps/host/
  src/main.ts
  src/harness/{dispatch,permissions,hooks,approvals,questions,sessions,memory}/index.ts   # harness kernel
  src/{store,vault,registry,egress,scheduler,launcher,transport,bundle,update,cli,platform}/index.ts
  src/mcp/{server,client}/index.ts      # node MCP server; host MCP client
  config/model-routing.default.json     # ModelRouting default (02)
  deps.allowlist.json                   # npm deps the host may use (C-05)
```

Each module `index.ts` starts with a header comment: purpose, owning workstream, C-IDs, link to the architecture doc.

## Import rules

| Rule (`.dependency-cruiser.cjs`)                         | Forbids                                                                                                                             | C-ID                              |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| `C-01-runtime-no-store-or-vault`                         | Runtime zone importing SQLite/SQLCipher/sqlite-vec/keychain bindings or host store/vault                                            | [C-01](../../CONSTRAINTS.md#c-01) |
| `C-01-host-sqlite-only-in-store`                         | `bun:ffi`, `bun:sqlite`, `node:sqlite` or a SQLite package in the host outside `src/store/` ([ADR-0033](../adr/README.md#adr-0033)) | [C-01](../../CONSTRAINTS.md#c-01) |
| `C-02-mcp-transports-only-in-host-client`                | MCP client transports outside `apps/host/src/mcp/client`                                                                            | [C-02](../../CONSTRAINTS.md#c-02) |
| `C-03-net-only-in-egress`                                | `net`/`http*`/`tls`/`dgram`/`undici`/`ws` in the host outside `src/egress/` and `src/transport/socket.ts`                           | [C-03](../../CONSTRAINTS.md#c-03) |
| `C-03-runtime-net-only-in-transport`                     | Network modules in the runtime zone outside `apps/agentd/src/host-socket/`                                                          | [C-03](../../CONSTRAINTS.md#c-03) |
| `C-03-egress-entry-only`                                 | Host modules importing anything of `src/egress/` but its `index.ts`, past the audit log                                             | [C-03](../../CONSTRAINTS.md#c-03) |
| `C-05-host-no-agent-sdk`                                 | Host importing `harness-core`, `llm`, `pack-format`, agent SDKs, AI SDK                                                             | [C-05](../../CONSTRAINTS.md#c-05) |
| `C-05-host-deps-allowlist`                               | Host importing an npm package not in `apps/host/deps.allowlist.json`                                                                | [C-05](../../CONSTRAINTS.md#c-05) |
| `C-06-spawn-only-in-launcher`                            | `child_process` / spawning outside `apps/host/src/launcher/`                                                                        | [C-06](../../CONSTRAINTS.md#c-06) |
| `C-15-client-no-webview`                                 | WebView modules in the client zone                                                                                                  | [C-15](../../CONSTRAINTS.md#c-15) |
| `C-18-spec-schema-only-zod`                              | `spec-schema` importing anything but `zod`                                                                                          | [C-18](../../CONSTRAINTS.md#c-18) |
| `C-20-no-telemetry-exporters`                            | Trace/telemetry exporter modules                                                                                                    | [C-20](../../CONSTRAINTS.md#c-20) |
| `C-23-relay-envelope-only`                               | Relay importing beyond `protocol` and `spec-schema`                                                                                 | [C-23](../../CONSTRAINTS.md#c-23) |
| `C-24-shared-no-platform`, `C-24-shared-no-ui-framework` | `node:`/`bun:` modules, React, React Native, Expo in the shared zone                                                                | [C-24](../../CONSTRAINTS.md#c-24) |
| `C-24-no-app-to-app`, `C-24-packages-no-apps`            | An app importing another app; a package importing an app                                                                            | [C-24](../../CONSTRAINTS.md#c-24) |
| `C-24-public-entry-only`                                 | Deep imports into another package's `src/` (only `src/index.ts`)                                                                    | [C-24](../../CONSTRAINTS.md#c-24) |
| `C-24-client-no-runtime-or-host`                         | Client zone importing runtime packages, testkit or the host                                                                         | [C-24](../../CONSTRAINTS.md#c-24) |
| `C-24-testkit-dev-only`, `C-24-config-presets-only`      | testkit outside tests/evals/e2e/tools; `@hn/config` outside config files                                                            | [C-24](../../CONSTRAINTS.md#c-24) |
| `C-24-allowed-deps-<dir>` (generated per package)        | Any `@hn` import not in the package table above                                                                                     | [C-24](../../CONSTRAINTS.md#c-24) |
| `C-30-host-no-untrusted-parsers`                         | Host importing pack/skill parsers                                                                                                   | [C-30](../../CONSTRAINTS.md#c-30) |
| `no-circular`                                            | Import cycles                                                                                                                       | —                                 |

**Complements to dependency-cruiser:**

| Mechanism                                                                                           | Enforces                                                                                           | C-ID                                                                 |
| --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Biome `noRestrictedGlobals` in `apps/host/src/**` except `egress/`                                  | No `fetch`, `WebSocket`, `XMLHttpRequest`, `EventSource`                                           | [C-03](../../CONSTRAINTS.md#c-03)                                    |
| Biome `noRestrictedGlobals` in `apps/host/src/**` except `egress/`, `launcher/`, `store/`, `vault/` | No `Bun` global                                                                                    | [C-01](../../CONSTRAINTS.md#c-01), [C-06](../../CONSTRAINTS.md#c-06) |
| Biome `noRestrictedGlobals` in the runtime zone except `host-socket/`                               | No `fetch`, `WebSocket`, `Bun`                                                                     | [C-03](../../CONSTRAINTS.md#c-03)                                    |
| Biome `noRestrictedGlobals` in `apps/**`, `packages/**`                                             | No `Function`                                                                                      | [C-15](../../CONSTRAINTS.md#c-15)                                    |
| Biome `noRestrictedImports` in `apps/host/src/**` except `launcher/`                                | No `child_process`, no bare `bun` (depcruise cannot match it)                                      | [C-06](../../CONSTRAINTS.md#c-06)                                    |
| Biome `noRestrictedImports` in the runtime zone                                                     | No bare `bun`                                                                                      | [C-01](../../CONSTRAINTS.md#c-01)                                    |
| Biome `noGlobalEval`                                                                                | No `eval`                                                                                          | [C-15](../../CONSTRAINTS.md#c-15)                                    |
| Zone tsconfig presets (`@hn/config/tsconfig/{base,lib,bun,node,client,worker}.json`)                | Shared code (`lib.json`, no ambient `types`) cannot typecheck against `process`, `window` or `Bun` | [C-24](../../CONSTRAINTS.md#c-24)                                    |
| `repo-guard host-deps`                                                                              | Host `package.json` deps ⊆ `deps.allowlist.json` (each entry: range, reason, ADR)                  | [C-05](../../CONSTRAINTS.md#c-05)                                    |
| `cargo-deny`, `onlyBuiltDependencies`, OSV                                                          | Supply chain                                                                                       | [C-25](../../CONSTRAINTS.md#c-25)                                    |
| `repo-guard generated` + hooks                                                                      | No hand edits to `specs/dist`, `crates/hn-specs/src/generated`                                     | [C-18](../../CONSTRAINTS.md#c-18)                                    |

### Gaps

- Keychain only in `apps/host/src/vault/` is a convention with no rule of its own yet. The binding is `Bun.secrets` (ADR-0037). Lint bans the `Bun` global in the host and the runtime zone, except in the host's `store/`, `egress/` and `launcher/`, and agentd's `host-socket/`. It does not ban it in the relay, the clients or the dev tools.
- Verify in P0 that dependency-cruiser resolves `bun:` built-ins; the `C-01` and `C-24-shared-no-platform` rules also match them by name.

## TypeScript setup

- **Source packages:** every package exports TS source (`"exports": {".": "./src/index.ts"}`); no build step, no project references, no `composite`. Bun, Metro, Wrangler and Vitest consume TS directly.
- Root `tsconfig.json` is a solution file (`files: []`) extending `@hn/config/tsconfig/base.json`; there is no root `tsconfig.base.json`.
- Each package's `tsconfig.json` extends one zone preset and runs `tsc --noEmit` via Turbo `typecheck`.
- Common compiler options: strict, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `verbatimModuleSyntax`, `moduleResolution: bundler`.
- One pnpm catalog pins shared versions (`catalogMode: strict`); React, React Native and Expo versions are decided by the Expo SDK from P3.
- Repo scripts in `tools/*` run on Node ≥24 with type stripping; `apps/host` and `apps/agentd` run on Bun.

## Phase-0 stubs

Every app, package, crate and tool has a manifest, `README.md`, `AGENTS.md` (≤40 lines) and `CLAUDE.md` (`@AGENTS.md`), so `pnpm install`, `pnpm typecheck` and `cargo check` pass on an empty repo. Client-zone stubs are plain TypeScript with no Expo or React Native deps until P3; `apps/desktop` has no deps until P2; `e2e/` is README + `package.json` until P3. Adding a package: [guides/add-a-package.md](../guides/add-a-package.md).

## Commands

`pnpm verify` runs the full definition of done (lint, typecheck, test, boundaries, guard, specs:check, docs:check, rust:check) and is what CI runs; `pnpm verify:fast` runs affected packages only. Full list: root `package.json` and [dev/conventions.md](../dev/conventions.md).

Decisions: [ADR-0002](../adr/README.md#adr-0002), [ADR-0004](../adr/README.md#adr-0004), [ADR-0023](../adr/README.md#adr-0023), [ADR-0031](../adr/README.md#adr-0031) · Constraints: [C-01](../../CONSTRAINTS.md#c-01), [C-03](../../CONSTRAINTS.md#c-03), [C-05](../../CONSTRAINTS.md#c-05), [C-06](../../CONSTRAINTS.md#c-06), [C-18](../../CONSTRAINTS.md#c-18), [C-23](../../CONSTRAINTS.md#c-23), [C-24](../../CONSTRAINTS.md#c-24), [C-25](../../CONSTRAINTS.md#c-25), [C-30](../../CONSTRAINTS.md#c-30)
