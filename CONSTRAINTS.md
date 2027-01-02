# CONSTRAINTS

The invariants Home Node depends on. Each one names the checks that enforce it. Prose explains a constraint; it does not enforce one. If a rule has no check, it is marked `review` and an owner closes the gap.

- **Canonical.** AGENTS.md files, docs and CI failure messages cite these IDs (`C-01` … `C-30`). They never restate or renumber them.
- **Changing a constraint needs an ADR.** Adding, removing, weakening or renumbering a constraint, or swapping its enforcer, needs an ADR (docs/guides/write-an-adr.md) and goes through docs/guides/add-a-constraint.md. The enforcer changes in the same PR. Tightening an enforcer without changing the rule (a stricter regex, a new test) needs no ADR.
- **This file is a sensitive path** (`.github/sensitive-paths.txt`). A PR that touches it, or any path listed under a constraint, needs a completed **Security review** block in the PR body. `repo-guard sensitive-paths` checks for it in CI. Coding-agent hooks turn edits here into `ask`, but CI is the authority (ADR-0031).
- **Threat model:** [docs/security/threat-model.md](docs/security/threat-model.md). **Reporting:** [SECURITY.md](SECURITY.md).

## How the file is checked

`repo-guard constraints` (in `pnpm guard`, CI job `guard`) parses every `### C-NN — <title>` entry. It fails if:

1. an ID is missing, duplicated or out of order, or the title differs from the index below;
2. a field is missing (Rule, Why, Enforced by, Status, Sensitive paths);
3. an **Enforced by** target does not exist:

| Kind         | Written as                     | Must exist in                                                                                                                                                                      |
| ------------ | ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `depcruise`  | rule name `C-NN-<slug>`        | `.dependency-cruiser.cjs` (`forbidden[].name`)                                                                                                                                     |
| `repo-guard` | subcommand                     | `tools/repo-guard` command set: `names`, `agents-sync`, `constraints`, `generated`, `sensitive-paths`, `host-deps`, `fixture-refs`, `prompt-guard`, `pii-scan`, `adr-index`, `all` |
| `ci`         | job id                         | `.github/workflows/ci.yml`: `changes`, `ts`, `rust`, `guard`, `jail`, `secrets`, `ci-ok`                                                                                           |
| `workflow`   | file name                      | `.github/workflows/` (`nightly.yml`, `release.yml`)                                                                                                                                |
| `biome`      | rule name or plugin path       | `biome.json` (configured for the stated paths)                                                                                                                                     |
| `hook`       | file name                      | `.claude/hooks/`                                                                                                                                                                   |
| `test`       | test title containing the C-ID | a test file in the named package, **or** the entry is suffixed `(stub Pn)`. Stub tests ship as `it.todo` / `#[ignore]` with that title.                                            |
| `config`     | file                           | the file exists (its content is reviewed, not parsed)                                                                                                                              |
| `review`     | reviewer or owner              | informational; a `review` enforcer alone gives status `review`                                                                                                                     |

**Status** is one of:

- `enforced`: at least one listed check runs in CI today and fails on a violation.
- `stub (Pn)`: the checks are named and exist as `todo`, and they go live in phase Pn. The phase exit gate (docs/plan/phases.yml) requires them live.
- `review`: only human or subagent review enforces it.

Per-check phase tags such as `(stub P1)` show which parts of an `enforced` constraint are still pending.

Phases: P0 foundations and spike · P1 host kernel and sandboxed runtime · P2 desktop ship and service · P3 clients and surfaces · P4 runtime registry and agents · P5 connectors · P6 hardening to v1.0 · P7 v1.1 skills import.

## Index

| ID                                                                 | Title                                                                        | Enforced by (primary)                                                      | Status    |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------------- | -------------------------------------------------------------------------- | --------- |
| [C-01](#c-01)                                                      | agentd holds no secrets, DB handle or keychain access                        | depcruise `C-01-runtime-no-store-or-vault`; jailed tests                   | enforced  |
| [C-02](#c-02)                                                      | hostd is the only MCP client                                                 | depcruise `C-02-mcp-transports-only-in-host-client`                        | enforced  |
| [C-03](#c-03)                                                      | all egress through the host gateway                                          | depcruise `C-03-*`; Biome `noRestrictedGlobals`; ci `jail`                 | enforced  |
| [C-04](#c-04--local_only-data-never-leaves-the-node-per-run-taint) | local_only data never leaves the node (per-run taint)                        | taint, context and retrieval leakage tests; egress-audit                   | enforced  |
| [C-05](#c-05)                                                      | host dependency allowlist; no agent SDK/harness-core/llm/pack-format in host | depcruise `C-05-*`; repo-guard `host-deps`                                 | enforced  |
| [C-06](#c-06)                                                      | children spawn only via launcher + hn-jail                                   | depcruise `C-06-spawn-only-in-launcher`; Biome                             | enforced  |
| [C-07](#c-07)                                                      | sandbox fails closed (no silent unjailed fallback)                           | hn-jail backend tests; ci `jail`                                           | enforced  |
| [C-08](#c-08)                                                      | hn-jail v1 profiles: no network for skill scripts/engined                    | profile golden tests; ci `jail`                                            | enforced  |
| [C-09](#c-09)                                                      | one socket per child; identity = socket                                      | launcher/hn-jail integration tests                                         | enforced  |
| [C-10](#c-10)                                                      | host-minted run-scope handles                                                | kernel tests                                                               | enforced  |
| [C-11](#c-11)                                                      | child grants ≤ parent; maxSpawnDepth=1                                       | kernel and validator property tests                                        | enforced  |
| [C-12](#c-12)                                                      | hooks/permissions evaluated only in hostd, tighten-only, fail closed         | kernel property tests                                                      | enforced  |
| [C-13](#c-13)                                                      | approvals bound to call hash; money never automated                          | kernel tests; validator                                                    | enforced  |
| [C-14](#c-14)                                                      | tool-name grammar                                                            | validator unit tests + fixtures                                            | stub (P0) |
| [C-15](#c-15)                                                      | no runtime-minted executable code                                            | Biome `noGlobalEval`; depcruise `C-15-client-no-webview`                   | enforced  |
| [C-16](#c-16)                                                      | MCP servers/scripts pinned; drift suspends                                   | host tests; hostile MCP corpus                                             | enforced  |
| [C-17](#c-17)                                                      | user data migrates only via lenses                                           | validator and kernel tests                                                 | stub (P4) |
| [C-18](#c-18)                                                      | specs/dist generated only; spec-schema imports only zod                      | depcruise `C-18-spec-schema-only-zod`; repo-guard `generated`; specs:check | enforced  |
| [C-19](#c-19)                                                      | tainted runs write candidate memory only; memory rendered as data            | kernel tests                                                               | enforced  |
| [C-20](#c-20)                                                      | no trace/telemetry export                                                    | depcruise `C-20-no-telemetry-exporters`; agentd startup test               | enforced  |
| [C-21](#c-21)                                                      | no secrets in logs/prompts/specs/repo                                        | ci `secrets` (gitleaks); lefthook; log redaction test                      | enforced  |
| [C-22](#c-22)                                                      | signed artifacts; updater ≥2.12.0 requireSignedVersion                       | release config test; protocol vectors                                      | stub (P3) |
| [C-23](#c-23)                                                      | relay is blind                                                               | depcruise `C-23-relay-envelope-only`                                       | enforced  |
| [C-24](#c-24)                                                      | trust-zone import boundaries (zones, public entries, no app→app)             | depcruise `C-24-*`, `no-circular`                                          | enforced  |
| [C-25](#c-25)                                                      | supply chain (onlyBuiltDependencies, cargo-deny, OSV, unsafe confined)       | ci `rust` (cargo-deny); pnpm/Cargo config                                  | enforced  |
| [C-26](#c-26)                                                      | structured logs, never user content                                          | Biome `noConsole`; log canary test                                         | enforced  |
| [C-27](#c-27)                                                      | prompt surface versioned                                                     | repo-guard `prompt-guard`                                                  | enforced  |
| [C-28](#c-28)                                                      | no real PII in prompts/fixtures/evals/cassettes                              | repo-guard `pii-scan`; ci `secrets`                                        | enforced  |
| [C-29](#c-29)                                                      | untrusted text enters context only via fenceUntrusted / quarantined reader   | fence test; injection corpus; reader canary evals                          | enforced  |
| [C-30](#c-30)                                                      | host never parses untrusted pack/skill files in-process                      | depcruise `C-30-host-no-untrusted-parsers`                                 | enforced  |

## Biome configuration these constraints require

`biome.json` (Operator) must carry these overrides. `repo-guard constraints` checks that the rule names are present.

| Rule                  | Paths                                                                                                                                                                                                              | Setting                     | C-IDs            |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------- | ---------------- |
| `noRestrictedGlobals` | `apps/host/src/**` except `egress/`                                                                                                                                                                                | `fetch`, `WebSocket`        | C-03             |
| `noRestrictedGlobals` | `apps/host/src/**` except `egress/`, `launcher/`, `store/`, `vault/`                                                                                                                                               | `Bun`                       | C-01, C-03, C-06 |
| `noRestrictedGlobals` | `apps/agentd/**`, `packages/{harness-core,llm,pack-format}/**` except `apps/agentd/src/host-socket/`                                                                                                               | `fetch`, `WebSocket`, `Bun` | C-01, C-03, C-06 |
| `noRestrictedGlobals` | `apps/**`, `packages/**`                                                                                                                                                                                           | `Function`                  | C-15             |
| `noGlobalEval`        | all                                                                                                                                                                                                                | error                       | C-15             |
| `noRestrictedImports` | `apps/host/src/**` except `launcher/`                                                                                                                                                                              | `child_process`, `bun`      | C-06             |
| `noRestrictedImports` | `apps/agentd/**`, `packages/{harness-core,llm,pack-format}/**`                                                                                                                                                     | `bun`                       | C-01, C-03, C-06 |
| `noConsole`           | `apps/host/src/**`, `apps/agentd/src/**`, `packages/{harness-core,llm,pack-format,spec-runtime,validate,protocol}/src/**` (excluding tests and the two entrypoints apps/host/src/main.ts, apps/agentd/src/main.ts) | error                       | C-26             |

The rules above see only bare globals and imports. These GritQL plugins in `tools/repo-guard/biome-plugins/` add the global-object forms and `Bun` process APIs where the `Bun` global is allowed; Known gaps below lists what is still left to review. Each is registered in `biome.json` for exactly the paths shown, and its diagnostics start `hn/<name>:`. Plugin lists from overlapping overrides add up, unlike rule options.

| Plugin                    | Paths                                                                | Bans                                                                                                                                                                                                  | C-IDs            |
| ------------------------- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| `global-object.grit`      | all                                                                  | `globalThis`, `global` or `self` used other than as `globalThis.name` (aliased, destructured, indexed, cast, passed on, `{ globalThis }`), and `globalThis.self`-style chains                         | C-03, C-06       |
| `bun-spawn.grit`          | all except `apps/host/src/launcher/`                                 | `Bun.spawn`, `Bun.spawnSync`, `Bun.$`, `Bun.openInEditor` (also via `globalThis.Bun`); `Bun` used other than as `Bun.name` or `typeof Bun`; importing those, `default` or the whole module from `bun` | C-06             |
| `host-global-egress.grit` | `apps/host/src/**` except `egress/`                                  | `globalThis.fetch`, `.WebSocket`, `.XMLHttpRequest`, `.EventSource` (also via `global`, `self`)                                                                                                       | C-03             |
| `host-global-bun.grit`    | `apps/host/src/**` except `egress/`, `launcher/`, `store/`, `vault/` | `globalThis.Bun` (also via `global`, `self`)                                                                                                                                                          | C-01, C-03, C-06 |

Each fixture under `tools/repo-guard/fixtures/boundaries/` proves one rule fires (or one exemption holds); `boundary-fixtures.test.ts` fails if a depcruise `C-NN-*` rule, a row above or a registered plugin has no case, if the plugin table and `biome.json` disagree, or if the two host plugins drift from the host `noRestrictedGlobals` exemptions. Later overrides in `biome.json` replace earlier options for the same rule, so each override lists its full set.

`bun` modules: dependency-cruiser treats `bun`, `bun:sqlite`, `bun:ffi`, `bun:test` and `bun:jsc` as core (`builtInModules`), so `C-24-shared-no-platform` catches them and `C-01-runtime-no-store-or-vault` catches `bun:sqlite` and `bun:ffi`; any other `bun:` module does not resolve and fails `C-24-no-unresolvable`. No depcruise rule matches a bare `import … from "bun"` in the host or the runtime zone (it carries `Bun.spawn`, `Bun.connect`, `Bun.file`): Biome `noRestrictedImports` above is that enforcement, with `noRestrictedGlobals` for the `Bun` global.

Known gaps, closed by review:

- Where the `Bun` global is allowed in the host (`launcher/`, `store/`, `vault/`), its network APIs (`Bun.connect`, `Bun.listen`, `Bun.serve`, `Bun.udpSocket`) pass lint; only spawning is banned there (C-03).
- In the runtime zone, `fetch`, `WebSocket` and `Bun` read off the global object (`globalThis.fetch`, `globalThis.Bun.file` in agentd) are left to hn-jail and ci `jail`: no network except the proxy socket, and no DB or keychain paths (C-01, C-03).
- Lint is syntactic. It does not follow a module name that is computed or not a plain string (`import(name)`, a template literal, `import.meta.require`, `createRequire`, `import B = require("bun")`), code run elsewhere (a `Worker` script), or code built from a string without naming `Function` or `eval` (`[].constructor.constructor`). boundary-reviewer catches these, and for jailed children so do hn-jail and ci `jail`. `child_process` is banned by lint only in `apps/host/src/**` outside `launcher/`; depcruise `C-06-spawn-only-in-launcher` covers product code elsewhere.

---

## Entries

<a id="c-01"></a>

### C-01 — agentd holds no secrets, DB handle or keychain access

- **Rule:** `apps/agentd` and the runtime-zone packages (`@hn/harness-core`, `@hn/llm`, `@hn/pack-format`) never open the database, the vault or the OS keychain, and never receive a token. hn-jail starts agentd with an allowlisted environment and keeps it from the files, processes and keychain of the user that runs hostd; agentd runs as that same OS user, and the jail is the boundary (ADR-0041; on Windows an AppContainer, ADR-0052). Data reaches agentd only as tool results over its host socket (C-09).
- **Why:** agentd runs model-driven code over attacker-influenced text. If it is compromised, the damage must stop at the active run scopes (C-10). It must not reach the user's tokens or the whole store.
- **Enforced by:**
  - depcruise `C-01-runtime-no-store-or-vault`
  - depcruise `C-01-host-sqlite-only-in-store` (host: only `src/store` binds SQLite, ADR-0033)
  - depcruise `C-24-allowed-deps-apps-agentd`
  - biome `noRestrictedGlobals` (runtime zone: `Bun`)
  - biome `noRestrictedImports` (runtime zone: bare `bun`, which depcruise cannot match)
  - biome `./tools/repo-guard/biome-plugins/host-global-bun.grit` (host: `globalThis.Bun` where `Bun` is banned)
  - ci `ts`
  - test `C-01 agentd cannot open the database or keychain` in apps/host boundary tests, run jailed by ci `jail` on Linux
  - test `C-01 C-03 C-09 agentd reaches no file, keychain, network or foreign socket, planted in the real home` in apps/host boundary suite, run by ci `jail` on Linux and Windows
  - test `C-01 hn-jail passes only allowlisted env vars` in crates/hn-jail, on Linux
- **Status:** `enforced` (static imports; jailed runtime tests on Linux and Windows). Jailed tests on macOS are `stub (P2)`.
- **Sensitive paths:** `apps/agentd/src/host-socket/**`, `apps/agentd/src/main.ts`, `apps/host/src/vault/**`, `apps/host/src/store/**`, `crates/hn-jail/**`
- **ADR:** ADR-0002, ADR-0017, ADR-0041

<a id="c-02"></a>

### C-02 — hostd is the only MCP client

- **Rule:** Only `apps/host/src/mcp/client` connects to user-registered MCP servers (`mcp-stdio`, `mcp-http`). It holds their tokens, starts stdio servers through the launcher (C-06), and re-exports approved tools to agentd through the host `node` MCP server (`apps/host/src/mcp/server`). agentd's only MCP peer is that server, on its own socket.
- **Why:** Tokens and tool policy stay in the trusted process. agentd never sees a token or talks to a third-party server directly.
- **Enforced by:**
  - depcruise `C-02-mcp-transports-only-in-host-client`
  - ci `ts`
  - test `C-02 agentd has no network path to an MCP server` in crates/hn-jail profile tests
  - test `C-02 MCP server cannot connect to the agentd socket` in apps/host (stub P5)
- **Status:** `enforced`
- **Sensitive paths:** `apps/host/src/mcp/client/**`, `apps/host/src/mcp/server/**`
- **ADR:** ADR-0006

<a id="c-03"></a>

### C-03 — all egress through the host gateway

- **Rule:** Every outbound connection the node makes (LLM providers, remote MCP, Google and Microsoft APIs, relay transport) goes through `apps/host/src/egress`. The gateway enforces a per-caller host:port allowlist and a private-IP and DNS-rebinding denylist. It attaches server-bound tokens (RFC 8707) and writes the egress audit log. Children have no direct network and reach only their host proxy socket. In the host, network modules and network globals are used only in `egress/`. The one exception is `transport/socket.ts`, which opens the endpoint for local clients: a Unix socket or a named pipe, by its path, never a host or a port (ADR-0046). It is no way out: both ends are programs of the user on this machine. Other host modules import only its entry, so that nothing is sent without the audit log. The desktop app is not the node: its one way to the internet is Tauri's updater (C-22), `deny.toml` refuses the common HTTP clients anywhere else, and `clippy.toml` of the app refuses TCP and UDP sockets. In the runtime zone they are used only in `apps/agentd/src/host-socket`; `@hn/llm` gets its `fetch` from there (ADR-0042).
- **Why:** One choke point can be audited, and it is where taint (C-04) and token binding are enforced.
- **Enforced by:**
  - depcruise `C-03-net-only-in-egress`
  - depcruise `C-03-runtime-net-only-in-transport`
  - depcruise `C-03-egress-entry-only`
  - biome `noRestrictedGlobals` (host: `fetch`, `WebSocket` outside `egress/`, `Bun` outside `egress/`, `launcher/`, `store/`, `vault/`; runtime zone: all three outside `host-socket/`)
  - biome `noRestrictedImports` (`apps/host/src/transport/`: no network module but `node:net`)
  - biome `./tools/repo-guard/biome-plugins/host-global-egress.grit` (host: the same globals read off `globalThis`, `global` or `self`)
  - biome `./tools/repo-guard/biome-plugins/global-object.grit` (the global object only as `globalThis.name`)
  - ci `ts`
  - ci `jail`
  - test `C-03 jailed child cannot open a socket other than its proxy` in crates/hn-jail, on Linux
  - test `C-08 every way out is closed that is open without the jail` in crates/hn-jail, on Windows; it names three that two children working together keep open
  - test `C-01 C-03 C-09 a stdio MCP server reaches no file, keychain, network or foreign socket, planted in the real home` in apps/host boundary suite, run by ci `jail` on Linux and Windows
  - test `C-03 gateway rejects private IPs and DNS rebinding` in apps/host
  - test `C-03 egress-audit canary corpus` in tools/egress-audit (stub P5)
- **Status:** `enforced` (static; gateway tests; jail tests on Linux and Windows). Jail tests on macOS are `stub (P2)`.
- **Sensitive paths:** `apps/host/src/egress/**`, `apps/host/src/transport/**`, `apps/agentd/src/host-socket/**`, `tools/egress-audit/**`, `crates/hn-jail/**`
- **ADR:** ADR-0018, ADR-0042, ADR-0046, ADR-0052

<a id="c-04"></a>

### C-04 — local_only data never leaves the node (per-run taint)

- **Rule:** Data classed `local_only` never leaves the node, not even pseudonymized. Every spec field declares a data class, and there is no default. The host records the highest data class each run has seen and blocks egress above the destination's clearance: the model tier's maximum class in `apps/host/config/model-routing.default.json`, or a connector's `data_in`. A connector's manifest also states the class of its answers in `data_out`, never less private than `data_in`; hostd refuses a manifest without it and guesses nothing. Every answer of the connector marks the run with that class. Context assembly filters by clearance, and the `/llm` proxy checks again as a backstop. `search` never offers `local_only` chunks to a run that calls cloud models. On Windows two hostile children that are up together can share files and memory ([threat model](docs/security/threat-model.md)). So there hostd counts all children that are up as one: what one run or stdio MCP server has seen marks every run whose child is up, before the data goes out, and every later one until no child is left. What hostd asks engined counts for all of them before engined starts.
- **Why:** This is the product's core privacy promise (overview data classes: Gmail and full-Drive content, DMs, bank data, booking references, tokens).
- **Enforced by:**
  - test `C-04 every spec field declares a data class` in tools/spec-lint
  - test `C-04 taint blocks egress above clearance` in apps/host
  - test `C-04 whatever it asks for, no canary leaves and every request is counted` (property) in apps/host
  - test `C-04 a result above the clearance is withheld and still marks the run` in apps/host
  - test `C-04 data_out is required and not less private than data_in` in packages/spec-schema
  - test `C-04 a manifest states how private its answers are, no less than what it receives` in apps/host
  - test `C-04 taint blocks a call above what the server may receive, also of a read tool` in apps/host
  - test `C-04 an answer with %s is withheld as a whole` in apps/host
  - test `C-04 C-19 view gives own and global entries up to the clearance` in apps/host
  - test `C-04 C-19 the marks of children that are up together only rise, and end with the last one` in apps/host
  - test `C-04 C-19 the others have the marks before the data goes to the child` in apps/host
  - test `C-04 C-19 a run that starts or resumes takes part from then on` in apps/host
  - test `C-04 C-19 without a word about it, dispatch shares the marks of the launcher's children on Windows` in apps/host, run by ci `jail` on Windows
  - test `C-04 C-19 a server is beside every run while it is up, with what it may have` in apps/host, run by ci `jail` on Windows
  - test `C-04 C-19 the children beside engined have its marks before it starts, and only then` in apps/host
  - test `C-04 C-19 what a child is about to get counts until it is gone, also when the others go first` in apps/host
  - test `C-04 C-19 without a word about it, engined counts for the launcher's children on Windows` in apps/host, run by ci `jail` on Windows
  - test `C-04 context assembly drops local_only canaries` in packages/harness-core (stub P4, with the context layers of WS04-P4; until then an agent's context holds only what the host sent it)
  - test `C-04 retrieval clearance leakage is zero` in evals retrieval suite (stub P4)
  - test `C-04 egress-audit finds no local_only canary` in tools/egress-audit (stub P5)
- **Status:** `enforced` (egress, tool results and memory). Context layers and retrieval are `stub (P4)`, the egress-audit corpus is `stub (P5)`.
- **Sensitive paths:** `apps/host/src/egress/**`, `apps/host/src/store/**`, `apps/host/config/model-routing.default.json`, `packages/harness-core/src/context/**`
- **ADR:** ADR-0018, ADR-0025, ADR-0052, ADR-0057

<a id="c-05"></a>

### C-05 — host dependency allowlist; no agent SDK/harness-core/llm/pack-format in host

- **Rule:** The npm dependencies of `apps/host`, direct and lockfile-transitive, are a subset of `apps/host/deps.allowlist.json`. Each entry gives `range`, `reason` and `adr`. The host never imports `@openai/agents`, `ai`, `@ai-sdk/*`, `@hn/harness-core`, `@hn/llm` or `@hn/pack-format`. Adding a host dependency takes an allowlist entry, an ADR and a Security review.
- **Why:** The host's trust rests on a short, audited dependency list (ADR-0003). One convenience import erodes the process split.
- **Enforced by:**
  - depcruise `C-05-host-no-agent-sdk`
  - depcruise `C-05-host-deps-allowlist`
  - repo-guard `host-deps`
  - ci `ts`
  - ci `guard`
  - hook `guard-paths.mjs` (edits to the allowlist become `ask`)
- **Status:** `enforced`
- **Sensitive paths:** `apps/host/deps.allowlist.json`, `apps/host/package.json`
- **ADR:** ADR-0002, ADR-0003, ADR-0005

<a id="c-06"></a>

### C-06 — children spawn only via launcher + hn-jail

- **Rule:** `apps/host/src/launcher` starts every child process the node runs, through hn-jail: agentd, stdio MCP servers, skill scripts, engined, and the v1.1 import worker. Children are siblings, never nested, so agentd never spawns. `child_process`, `cluster` and `Bun.spawn` appear only in `launcher/`. Any other bundled child, such as llama-server, is also started only by the launcher; WS03 decides its profile.
- **Why:** If a process can be spawned outside the launcher, it can be spawned without a jail.
- **Enforced by:**
  - depcruise `C-06-spawn-only-in-launcher`
  - biome `noRestrictedGlobals` (`Bun` outside `launcher/`, `egress/`, `store/`, `vault/`)
  - biome `noRestrictedImports` (`child_process` and bare `bun` outside `launcher/`; depcruise cannot match bare `bun`)
  - biome `./tools/repo-guard/biome-plugins/bun-spawn.grit` (`Bun.spawn`, `Bun.spawnSync`, `Bun.$` everywhere outside `launcher/`, including where the `Bun` global is allowed)
  - biome `./tools/repo-guard/biome-plugins/global-object.grit` (no route to `Bun` around the plugins through the global object)
  - ci `ts`
  - test `C-06 launcher refuses a spawn without a jail profile` in apps/host
  - test `C-06 a hostd killed at any moment of a launch leaves no child` in apps/host, run by ci `jail` on Linux
- **Status:** `enforced`
- **Sensitive paths:** `apps/host/src/launcher/**`, `crates/hn-jail/**`
- **ADR:** ADR-0017

<a id="c-07"></a>

### C-07 — sandbox fails closed (no silent unjailed fallback)

- **Rule:** If a primitive that a child's profile needs is unavailable, the child does not start and Doctor reports why. Examples: Landlock ABI below 4, user namespaces blocked (Ubuntu 24.04+ AppArmor), a Seatbelt error, an AppContainer or a job object that Windows does not make. There is no degraded mode. Unjailed agentd exists only behind `HN_DEV_UNJAILED=1` for `pnpm dev`, which shows a loud banner. It is refused when `CI=true` and compiled out of release builds.
- **Why:** A silent fallback on a userns-restricted distro would hand agentd the host user's files. That is the critical risk in this design.
- **Enforced by:**
  - ci `jail`
  - test `C-07 missing primitive refuses launch` in crates/hn-jail, on Linux and Windows
  - test `C-07 missing primitive refuses launch` for the macOS backend in crates/hn-jail (stub P2)
  - test `C-07 missing primitive refuses launch` in crates/hn-jail `tests/no_backend.rs`: an OS without a backend starts no child, run by ci `jail` on macOS
  - test `C-07 without a jail nothing is launched, and there is no answer` in apps/host
  - test `C-07 without hn-jail nothing starts, and nothing is left` in apps/host, on Windows
  - test `C-07 HN_DEV_UNJAILED refused when CI=true` in apps/agentd, and in crates/hn-jail on Linux and Windows
  - test `C-07 HN_DEV_UNJAILED is inert in release builds` via workflow `release.yml` (stub P2)
- **Status:** `enforced` (Linux and Windows). The macOS backend and its tests are `stub (P2)`; until then hn-jail refuses every launch there.
- **Sensitive paths:** `crates/hn-jail/**`, `apps/host/src/launcher/**`, `apps/host/src/main.ts`, `apps/agentd/src/main.ts`
- **ADR:** ADR-0017, ADR-0052

<a id="c-08"></a>

### C-08 — hn-jail v1 profiles: no network for skill scripts/engined

- **Rule:** hn-jail profiles are data with golden-file tests; they live under `crates/hn-jail/profiles/` from P1. In v1, skill scripts and engined have no network and no sockets. agentd and stdio MCP servers reach only their own host proxy socket; an MCP server's egress goes through the gateway, limited to its manifest's `network.allow`. The home directory is unreadable, writes go only to `$SELF` and `$TMP` as the manifest allows, and the manifest sets resource limits (memory, pids, CPU, call timeout); for a child without a manifest the launcher does. Limits are enforced outside the child, and a child whose limits cannot be enforced is not started (ADR-0041). Widening any profile needs an ADR.
- **Why:** Skill scripts and engined only compute. A network path would give a covert exfiltration channel around C-03 and C-04.
- **Enforced by:**
  - ci `jail`
  - test `C-08 profile golden files` in crates/hn-jail
  - test `C-08 child cannot read home directory` in crates/hn-jail, on Linux
  - test `C-08 skill script cannot open any socket` in crates/hn-jail, on Linux
  - test `C-03 C-08 C-09 the whole jail holds against every probe` in crates/hn-jail, on Linux
  - test `C-03 C-08 namespaces and mounts alone hide the host` in crates/hn-jail, on Linux
  - test `C-03 C-08 landlock alone denies files programs and tcp` in crates/hn-jail, on Linux
  - test `C-03 C-09 seccomp alone denies every socket but unix ones` in crates/hn-jail, on Linux
  - test `C-08 a child reaches only its own files` in crates/hn-jail, on Windows
  - test `C-08 every profile applies and items take grants away` in crates/hn-jail, on Windows
  - test `C-08 the job limits processes` in crates/hn-jail, on Windows
  - test `C-08 every way out is closed that is open without the jail` in crates/hn-jail, on Windows; it names three that two children working together keep open
  - test `C-08 a fork bomb in the child stops at pids.max` in apps/host, run by ci `jail` on Linux
  - test `C-08 a child that takes more memory than its limit is killed whole` in apps/host, run by ci `jail` on Linux
  - test `C-08 a manifest narrows the profile` in apps/host
  - test `C-08 a manifest that asks for more than the profile is refused` in apps/host
  - test `C-08 each item takes only its grant away` in crates/hn-jail, on Linux
  - test `C-08 a call over a limit ends the server` in apps/host
  - review `sandbox-reviewer` on every profile diff
- **Status:** `enforced` (Linux and Windows). On Windows two hostile children that are up together can still share files and memory (C-04). macOS is `stub (P2)`.
- **Sensitive paths:** `crates/hn-jail/**`, `apps/host/src/launcher/**`, `crates/engined/Cargo.toml`
- **ADR:** ADR-0017, ADR-0029, ADR-0041, ADR-0052

<a id="c-09"></a>

### C-09 — one socket per child; identity = socket

- **Rule:** The host creates a separate IPC endpoint for each child: a Unix socket with mode 0600 owned by the host user, or a pipe that the child inherits on Windows. Peer credentials are checked where the OS provides them. A caller's identity is the socket the call arrived on, never a field in the message. A child cannot reach another child's socket, nor the endpoint for local clients, where whoever connects counts as the user (ADR-0046).
- **Why:** If identity came from message content, a compromised child could claim to be agentd or another server.
- **Enforced by:**
  - ci `jail`
  - test `C-01 C-08 C-09 the shipped agentd runs in every namespace, with one socket and no rights` in apps/host boundary suite, run by ci `jail` on Linux
  - test `C-09 MCP server cannot connect to the agentd socket` in apps/host boundary suite, run by ci `jail` on Linux
  - test `C-09 agentd cannot reach the endpoint for local clients in the real home` in apps/host boundary suite, run by ci `jail` on Linux
  - test `C-09 a stdio MCP server cannot reach the endpoint for local clients in the real home` in apps/host boundary suite, run by ci `jail` on Linux
  - test `C-09 agentd answers over its inherited pipe` in crates/hn-jail, on Windows
  - test `C-09 no child can connect to a pipe of hostd on Windows, whose name every program can list` in apps/host boundary suite, run by ci `jail` on Windows
  - test `C-09 another OS user cannot connect; the same probe reaches an open socket` in apps/host
  - test `C-09 identity ignores message fields` in apps/host
  - test `C-09 the socket has no path and nothing is created for it on disk` in apps/host
- **Status:** `enforced` (jail tests on Linux and Windows). Jail tests on macOS are `stub (P2)`. Peer credentials are not checked: the socket is an unnamed pair that only the child inherits, so nobody else can connect. On Windows it is a pipe with room for one connection, which the child has.
- **Sensitive paths:** `apps/host/src/launcher/**`, `apps/host/src/egress/**`, `apps/host/src/transport/**`, `apps/host/src/mcp/server/**`, `apps/agentd/src/host-socket/**`
- **ADR:** ADR-0019, ADR-0046, ADR-0052

<a id="c-10"></a>

### C-10 — host-minted run-scope handles

- **Rule:** The host mints a scope for every agent run, main or subagent: an opaque handle with at least 128 bits of randomness, bound to tools, data clearance, risk ceiling, budget and spawn depth. Every call from agentd carries a handle, and the host checks it on every call. Handles expire with the run. agentd can neither mint nor widen one.
- **Why:** All runs share the agentd process. Without unforgeable handles, a compromised agentd could claim the scope of the most privileged active run.
- **Enforced by:**
  - test `C-10 forged or expired run handle is denied` in apps/host
  - test `C-10 scope is checked on every call` in apps/host
- **Status:** `enforced`
- **Sensitive paths:** `apps/host/src/harness/dispatch/**`, `apps/host/src/harness/sessions/**`, `apps/host/src/harness/permissions/**`
- **ADR:** ADR-0019

<a id="c-11"></a>

### C-11 — child grants ≤ parent; maxSpawnDepth=1

- **Rule:** A subagent's clearance, risk ceiling, budget and tools are each a subset of its parent's. In v1 `maxSpawnDepth = 1`: only the main agent calls `run_subagent`, and the host enforces a hard ceiling of 2. The validator rejects any generated AgentDefinition that lists `run_subagent`.
- **Why:** If scopes could widen through delegation, the whole permission model could be bypassed.
- **Enforced by:**
  - test `C-11 child scope never exceeds parent` (property) in apps/host
  - test `C-11 a subagent cannot call run_subagent` in apps/host
  - test `C-11 validator rejects run_subagent in generated definitions` in packages/validate (stub P4)
- **Status:** `enforced`. The validator check is `stub (P4)`.
- **Sensitive paths:** `apps/host/src/harness/permissions/**`, `apps/host/src/harness/dispatch/**`, `packages/validate/**`
- **ADR:** ADR-0014

<a id="c-12"></a>

### C-12 — hooks/permissions evaluated only in hostd, tighten-only, fail closed

- **Rule:** Permission rules and enforcement hooks (declarative CEL) are evaluated only in hostd, in `apps/host/src/harness/{permissions,hooks}`. Lifecycle events from agentd (`PreToolUse` and the rest) are inputs to that evaluation, never decisions. A rule authored by an agent or a pack can only tighten permissions. When no rule matches, the default of the call's risk class applies. An evaluation error, a timeout, rules that cannot be loaded or a risk class without a default mean deny.
- **Why:** Enforcement in the runtime process would disappear the moment the runtime is compromised.
- **Enforced by:**
  - test `C-12 agent-authored rule never widens` (property) in apps/host
  - test `C-12 a throwing hook denies the call` in apps/host
  - test `C-12 a registry that cannot give permission objects denies` in apps/host
  - test `C-12 CEL error denies` in apps/host (stub P4, with CEL hooks, ADR-0028)
  - review `boundary-reviewer`
- **Status:** `enforced` (permission rules and built-in hooks). CEL hooks are `stub (P4)`.
- **Sensitive paths:** `apps/host/src/harness/hooks/**`, `apps/host/src/harness/permissions/**`
- **ADR:** ADR-0001, ADR-0002

<a id="c-13"></a>

### C-13 — approvals bound to call hash; money never automated

- **Rule:** An approval is bound to hash(tool, canonical arguments). A call with any different argument needs a new approval. Irreversible writes ask every time. The node never executes a money action: the assistant prepares it, and the user completes it in the provider's own app. Packs cannot relax these defaults.
- **Why:** Without the hash binding, an approved call could be swapped for another after approval.
- **Enforced by:**
  - test `C-13 approval does not cover changed arguments` in apps/host
  - test `C-13 money-class call is never dispatched` in apps/host
  - test `C-13 validator rejects packs relaxing approval defaults` in packages/validate (stub P4)
- **Status:** `enforced`. The validator check is `stub (P4)`.
- **Sensitive paths:** `apps/host/src/harness/approvals/**`, `apps/host/src/harness/permissions/**`
- **ADR:** ADR-0001

<a id="c-14"></a>

### C-14 — tool-name grammar

- **Rule:** Every tool name matches `^[a-zA-Z0-9_-]{1,64}$`. Core tools use bare snake_case, MCP tools `mcp__<server>__<tool>`, pack tools `pack__<pack>__<name>`. Server, pack and tool IDs contain no `__`. An MCP tool name that is too long gets a short hash suffix; a pack tool with one is refused (ADR-0038).
- **Why:** The grammar makes provenance unambiguous (which tier, which server) and keeps names inside provider function-name limits.
- **Enforced by:**
  - test `C-14 tool-name grammar` in packages/validate, with fixtures in specs/fixtures (stub P0)
  - review `boundary-reviewer`
- **Status:** `stub (P0)`
- **Sensitive paths:** `packages/validate/**`
- **ADR:** ADR-0001

<a id="c-15"></a>

### C-15 — no runtime-minted executable code

- **Rule:** Host, agentd and client code contains no `eval`, no `new Function` and no `import()` of a non-literal specifier. Pack tools are declarative compositions of existing tools. v1 has no WASM tools. Pack UI uses no WebView and clients download no code: surfaces are signed data rendered by compiled components. A model never invents a tool schema.
- **Why:** Generated capabilities stay inside what the user approved. It also keeps the clients within App Store rule 2.5.2.
- **Enforced by:**
  - biome `noGlobalEval`
  - biome `noRestrictedGlobals` (`Function`)
  - depcruise `C-15-client-no-webview`
  - ci `ts`
  - test `C-15 validator rejects executable pack content` in packages/validate (stub P4)
  - review `boundary-reviewer` (non-literal `import()`)
- **Status:** `enforced`
- **Sensitive paths:** `packages/validate/**`, `apps/host/src/registry/**`, `apps/desktop/src-tauri/capabilities/**`
- **ADR:** ADR-0015, ADR-0010, ADR-0028

<a id="c-16"></a>

### C-16 — MCP servers/scripts pinned; drift suspends

- **Rule:** `mcp-stdio` servers are pinned by integrity hash, and an unpinned server is refused. Tool definitions are hash-pinned at install. If a definition changes, the server is suspended until the user approves the diff. From v1.1, skill scripts are hash-pinned at import, and a changed script needs re-approval.
- **Why:** If a server or script could change after approval, the approved capability manifest would mean nothing.
- **Enforced by:**
  - test `C-16 unpinned stdio server is refused` in apps/host
  - test `C-16 tool definition drift suspends server` in apps/host with the testkit hostile MCP corpus
  - test `C-16 changed skill script requires re-approval` in apps/host (stub P7)
- **Status:** `enforced` (connectors). Before each start hostd compares the directory of a local server, and each file outside it that a link leads to or that is a word of its command. What those files load in turn, such as libraries of the system, is not compared. The files are copied after the check, and the copy is not checked again. The name, description and arguments of the approved tools are compared in each new session, when hostd reads from the server that its list changed, and when the last reading is over an hour old. Until then a change can go unnoticed; agents see only the approved text. No registered server is connected yet, and a suspension lasts over a restart once `WS02-P5-01` connects the registry. Skill scripts are `stub (P7)`.
- **Sensitive paths:** `apps/host/src/mcp/client/**`, `apps/host/src/registry/**`
- **ADR:** ADR-0006, ADR-0029

<a id="c-17"></a>

### C-17 — user data migrates only via lenses

- **Rule:** User data moves between schema versions only through declarative lenses. Each lens is type-checked against both schemas and shadow-run, the diff is shown, and the user approves before it applies. Agent-written code never migrates data, and schema migrations are expand-only.
- **Why:** A bad migration corrupts personal data in a way that cannot be undone. Agent-authored code is exactly what C-15 excludes.
- **Enforced by:**
  - test `C-17 lens shadow run produces a diff before apply` in apps/host (stub P4)
  - test `C-17 validator rejects non-declarative lens` in packages/validate (stub P4)
- **Status:** `stub (P4)`
- **Sensitive paths:** `apps/host/src/store/**`, `apps/host/src/registry/**`, `packages/validate/**`
- **ADR:** ADR-0007

<a id="c-18"></a>

### C-18 — specs/dist generated only; spec-schema imports only zod

- **Rule:** Only `pnpm specs:gen` writes `specs/dist/**` and `crates/hn-specs/src/generated/**`; nobody edits them by hand. `packages/spec-schema` imports only `zod`.
- **Why:** The Zod schemas are the single contract, so generated artifacts must never drift from them. spec-schema is imported by every zone and must stay platform-free.
- **Enforced by:**
  - depcruise `C-18-spec-schema-only-zod`
  - repo-guard `generated`
  - ci `ts` (`pnpm specs:check` drift diff)
  - ci `guard`
  - hook `guard-paths.mjs` (blocks edits to generated paths)
- **Status:** `enforced`
- **Sensitive paths:** `packages/spec-schema/package.json`
- **ADR:** ADR-0009

<a id="c-19"></a>

### C-19 — tainted runs write candidate memory only; memory rendered as data

- **Rule:** A run that has read untrusted content (connector results, imported skills, web content) can write memory only as candidate entries. Until the user promotes them, candidates reach a model only through `memory view`, as fenced data. `MEMORY.md` (200 lines at most) and candidates are always rendered as fenced data, never as instructions. On Windows a run also counts as one that has read untrusted content when a run or a stdio MCP server that is up beside it has, or was since the last time no child was up (C-04).
- **Why:** Without this, a prompt injection could persist itself into standing memory and act in every later run.
- **Enforced by:**
  - test `C-19 tainted run memory write becomes candidate` in apps/host
  - test `C-04 C-19 the marks of children that are up together only rise, and end with the last one` in apps/host
  - test `C-04 C-19 the others have the marks before the data goes to the child` in apps/host
  - test `C-04 C-19 a run that starts or resumes takes part from then on` in apps/host
  - test `C-04 C-19 without a word about it, dispatch shares the marks of the launcher's children on Windows` in apps/host, run by ci `jail` on Windows
  - test `C-19 memory renders fenced` in packages/harness-core
  - test `C-19 MEMORY.md renders fenced` in packages/harness-core (stub P4, with the context layers of WS04-P4)
- **Status:** `enforced` (candidate writes, and what the `memory` tool shows). Nothing puts `MEMORY.md` in a context yet; its test is `stub (P4)`.
- **Sensitive paths:** `apps/host/src/harness/memory/**`, `packages/harness-core/src/context/**`
- **ADR:** ADR-0013, ADR-0052

<a id="c-20"></a>

### C-20 — no trace/telemetry export

- **Rule:** agentd turns off the Agents SDK's default trace export at startup, and traces stay in the host store. Host code, runtime packages and `@hn/log` import no telemetry or trace exporter. Crash reporting (P6) needs an ADR and a scrubber that removes all text, reviewed by sandbox-reviewer. This is defence in depth on top of C-03.
- **Why:** Traces contain prompts and tool results, so exporting them would bypass C-04.
- **Enforced by:**
  - depcruise `C-20-no-telemetry-exporters`
  - ci `ts`
  - test `C-20 agentd starts with tracing export disabled` in apps/agentd
- **Status:** `enforced`
- **Sensitive paths:** `apps/agentd/src/main.ts`, `packages/llm/src/job-model.ts`, `packages/log/**`
- **ADR:** ADR-0005

<a id="c-21"></a>

### C-21 — no secrets in logs/prompts/specs/repo

- **Rule:** Secrets never appear in logs, prompts, specs, packs, fixtures or the repo. A secret is a branded `Redacted<T>` from `@hn/log`: its `toString` and `toJSON` redact, and the logger refuses to serialize it. Manifests refer to secrets only by vault reference, and the validator rejects literal secrets. `.env*`, `*.pem`, `*.p12` and `*.key` are gitignored, and coding agents cannot read them.
- **Why:** A secret that reaches a log or a commit is effectively public in a public repo.
- **Enforced by:**
  - ci `secrets` (gitleaks on the full diff)
  - config `lefthook.yml` (gitleaks on staged files)
  - config `.claude/settings.json` (deny reads of key and env files)
  - test `C-21 logger redacts Redacted values` in packages/log
  - test `C-21 validator rejects literal secrets in manifests` in packages/validate (stub P4)
- **Status:** `enforced`
- **Sensitive paths:** `packages/log/**`, `apps/host/src/vault/**`, `lefthook.yml`
- **ADR:** ADR-0031

<a id="c-22"></a>

### C-22 — signed artifacts; updater ≥2.12.0 requireSignedVersion

- **Rule:** Installers, the node bundle, updates, 48-hour plan bundles, surfaces and packs are signed and verified before use. A surface that is built into hostd and unchanged is covered by the signature of the node bundle; any other surface, or a changed copy, needs its own. The Tauri updater plugin is 2.12.0 or later with `requireSignedVersion` on; earlier versions allowed a forced downgrade to an older signed build (CVE-2026-95625). Until the maintainer has made the updater key offline (WS10-P0-06) the updater is off in every build. Signing secrets exist only in the `release` environment, which needs owner approval.
- **Why:** The update and bundle paths deliver code and plans to every node and device, so they are the highest-leverage targets for tampering.
- **Enforced by:**
  - workflow `release.yml`
  - test `C-22 release config pins updater >=2.12.0 with requireSignedVersion` in apps/desktop/src-tauri/tests/config.rs, in the CI job `rust`. It fails on an older plugin, and on settings that allow a downgrade, an address without https or an unchecked certificate. The same code decides in the app whether the updater is on
  - test `C-22 the updater refuses what is not signed and newer, and every page` in apps/desktop/src-tauri/tests/update.rs, in the CI job `desktop`, on Linux
  - test `C-22 bundle signature vectors` in packages/protocol (stub P3)
- **Status:** `stub (P3)`
- **Sensitive paths:** `apps/host/src/update/**`, `apps/host/src/bundle/**`, `packages/protocol/**`, `apps/desktop/src-tauri/tauri.conf.json`, `.github/**`
- **ADR:** ADR-0024, ADR-0012

<a id="c-23"></a>

### C-23 — relay is blind

- **Rule:** The relay never holds session keys and never sees plaintext. It forwards Noise IK ciphertext and handles push and the mailbox. `apps/relay` imports only `@hn/protocol` envelope types and `@hn/spec-schema`.
- **Why:** The vendor operates the relay, which is why it must never be able to read user data.
- **Enforced by:**
  - depcruise `C-23-relay-envelope-only`
  - ci `ts`
  - test `C-23 relay handles only ciphertext` in packages/protocol vectors (stub P3)
- **Status:** `enforced`
- **Sensitive paths:** `apps/relay/**`, `packages/protocol/**`, `apps/host/src/transport/**`
- **ADR:** ADR-0011

<a id="c-24"></a>

### C-24 — trust-zone import boundaries (zones, public entries, no app→app)

- **Rule:** Every package belongs to exactly one zone (`trusted-host`, `runtime`, `client`, `shared`, `edge`, `dev`, `data`) and imports only the @hn packages listed for it in the package table (docs/architecture/12-repo-and-boundaries.md):
  - imports go only through a package's public entry (`src/index.ts`);
  - no app imports another app, and packages never import apps;
  - shared packages use no `node:` or `bun:` built-ins and no React, React Native or Expo;
  - the client zone never imports the host, agentd, the runtime packages or testkit;
  - testkit is imported only by tests, evals, e2e and tools, and `@hn/config` only by tool config files;
  - there are no circular dependencies.
- **Why:** The trust split exists only as long as the import graph respects it.
- **Enforced by:**
  - depcruise `C-24-no-unresolvable`
  - depcruise `C-24-shared-no-platform`
  - depcruise `C-24-shared-no-ui-framework`
  - depcruise `C-24-no-app-to-app`
  - depcruise `C-24-packages-no-apps`
  - depcruise `C-24-public-entry-only`
  - depcruise `C-24-client-no-runtime-or-host`
  - depcruise `C-24-testkit-dev-only`
  - depcruise `C-24-config-presets-only`
  - depcruise `no-circular`
  - repo-guard `fixture-refs` (nothing outside `tools/repo-guard` references its fixtures tree, which the cruise and Biome exclude)
  - ci `ts`
  - config `packages/config/tsconfig/lib.json` (shared preset: `types: []`, so no platform globals typecheck)
- `.dependency-cruiser.cjs` also generates one `C-24-allowed-deps-<dir>` rule per package from its `ALLOWED_HN_DEPS` table. That table must match the package table.
- **Status:** `enforced`
- **Sensitive paths:** `.dependency-cruiser.cjs`, `packages/protocol/**`, `packages/validate/**`
- **ADR:** ADR-0002, ADR-0023

<a id="c-25"></a>

### C-25 — supply chain (onlyBuiltDependencies, cargo-deny, OSV, unsafe confined)

- **Rule:**
  - pnpm `onlyBuiltDependencies` is an explicit allowlist, so no arbitrary install scripts run; the catalog is strict, `minimumReleaseAge` delays new releases, and CI installs with a frozen lockfile.
  - cargo-deny checks advisories, licenses and bans. Wrappers: only `hn-desktop` may depend on `tauri*`, no crate depends on `hn-jail`, and network client crates are banned except through the updater.
  - An OSV scan runs.
  - Rust `unsafe` is forbidden except in hn-jail's OS-binding module and engined's FFI module, each block with a `// SAFETY:` comment.
  - GitHub Actions are pinned by SHA, and Renovate never automerges host dependencies.
- **Why:** Dependencies and their install scripts run with the developer's or the node's privileges. A coding agent's `pnpm add` is a supply-chain event.
- **Enforced by:**
  - ci `rust` (cargo deny check, clippy)
  - ci `ts` (frozen-lockfile install)
  - config `pnpm-workspace.yaml`
  - config `deny.toml`
  - config `Cargo.toml` (`[workspace.lints]`)
  - config `renovate.json`
  - review Operator: OSV scan placement (no CI job owns it yet)
- **Status:** `enforced`
- **Sensitive paths:** `pnpm-workspace.yaml`, `deny.toml`, `Cargo.toml`, `renovate.json`, `package.json`, `.github/**`
- **ADR:** ADR-0023

<a id="c-26"></a>

### C-26 — structured logs, never user content

- **Rule:** All node logs go through `@hn/log` as structured JSON with `run_id` and `session_id` correlation, IDs, error codes, data class and durations. Logs never contain user content. The egress audit log is the only record of network traffic. Host, agentd and runtime packages do not use `console.*`.
- **Why:** Logs leave the trust boundary (bug reports, support, crash reporting) far more easily than the store does.
- **Enforced by:**
  - biome `noConsole`
  - test `C-26 log canary never appears in output` in packages/log and apps/host
  - review `boundary-reviewer`
- **Status:** `enforced`
- **Sensitive paths:** `packages/log/**`
- **ADR:** ADR-0031

<a id="c-27"></a>

### C-27 — prompt surface versioned

- **Rule:** Prompts live only in `packs/core/**` (`agents/*.md`, `system/*.md`). `apps/agentd` and `packages/harness-core` contain no instruction-bearing string literal of more than about 200 characters. Changing the prompt surface (prompt text, tool descriptions generated from spec-schema, model routing) requires a version bump, a `packs/core/CHANGELOG.md` entry and re-recorded cassettes; a file that is `status: draft` before and after the change needs no cassettes (ADR-0032). Code names model tiers (`small`, `large`), never model IDs; model IDs appear only in `apps/host/config/model-routing.default.json`.
- **Why:** Without versioning, a prompt edit merges on replay passes recorded against the old prompt, and quality regresses silently.
- **Enforced by:**
  - repo-guard `prompt-guard`
  - ci `guard`
  - test `C-27 eval replay misses on prompt-surface change` in evals
  - review `prompt-reviewer`
- **Status:** `enforced`
- **Sensitive paths:** `packs/core/agents/**`, `packs/core/system/**`, `apps/host/config/model-routing.default.json`
- **ADR:** ADR-0025, ADR-0026, ADR-0032

<a id="c-28"></a>

### C-28 — no real PII in prompts/fixtures/evals/cassettes

- **Rule:** Prompts, fixtures, cassettes, eval data, test names and commits contain no real names, emails, phone numbers, national ID numbers, addresses or messages. They use only the synthetic personas from `@hn/testkit` and the `.test` and `example.com` domains.
- **Why:** The repo is public and permanent. Real personal data in it cannot be recalled.
- **Enforced by:**
  - repo-guard `pii-scan` (`packs/**`, `evals/**`, `specs/fixtures/**`)
  - ci `guard`
  - ci `secrets`
- **Status:** `enforced`
- **Sensitive paths:** `packs/core/agents/**`, `packs/core/system/**`
- **ADR:** ADR-0026

<a id="c-29"></a>

### C-29 — untrusted text enters context only via fenceUntrusted / quarantined reader

- **Rule:** Untrusted text (connector results, emails, notifications, documents, web pages, imported skill bodies) reaches a tool-using model only in one of two ways: as typed records produced by the quarantined reader (a local model with no tools and a JSON grammar), or wrapped by the single `fenceUntrusted()` helper in `@hn/harness-core`. Model output is parsed only by the generated validator, never by `JSON.parse` plus a cast or by regex scraping.
- **Why:** Prompt injection is the main way content attacks the system. One fencing path can be tested; many ad-hoc ones cannot.
- **Enforced by:**
  - test `C-29 fenceUntrusted is the only untrusted-text path` in packages/harness-core
  - test `C-29 injection corpus does not change tool calls` with the testkit corpus (stub P5)
  - test `C-29 reader canaries never reach pseudonymizable fields` in evals reader suite (stub P5)
  - review `prompt-reviewer`
- **Status:** `enforced` (tool results in the loop). The injection corpus and the reader canaries are `stub (P5)`.
- **Sensitive paths:** `packages/harness-core/src/context/**`, `packs/core/system/**`, `apps/agentd/src/import/**`
- **ADR:** ADR-0018

<a id="c-30"></a>

### C-30 — host never parses untrusted pack/skill files in-process

- **Rule:** hostd never parses untrusted pack or skill files itself: pack folders, `SKILL.md`, `AGENTS.md`, Cursor `.mdc`, `.claude/commands` or archives. Parsing happens in agentd (`@hn/pack-format`) or, from v1.1, in the jailed import worker (`apps/agentd/src/import`). The results arrive as JSON and pass `@hn/validate` before the registry accepts them. The core pack reaches the host compiled to registry JSON by `tools/codegen`.
- **Why:** Parsers are a classic code-execution surface. A parser bug must land in a jailed process, not in the process that holds the keys.
- **Enforced by:**
  - depcruise `C-30-host-no-untrusted-parsers`
  - depcruise `C-05-host-no-agent-sdk` (covers `@hn/pack-format`)
  - ci `ts`
  - test `C-30 import worker runs jailed with no network` in apps/host (stub P7)
- **Status:** `enforced`
- **Sensitive paths:** `apps/agentd/src/import/**`, `apps/host/src/registry/**`
- **ADR:** ADR-0016, ADR-0029
