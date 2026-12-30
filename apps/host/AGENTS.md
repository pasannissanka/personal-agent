# @hn/host — hostd: harness kernel plus store, vault, registry, egress, scheduler, launcher, node MCP server, MCP client, transport, bundle, update, CLI

Zone: trusted-host · Workstream: WS02 · Active from: P1 · Status: store, vault, registry, permissions, hooks, approvals, questions, dispatch, sessions, memory, scheduler, egress, launcher (agentd, engined, stdio MCP servers), node MCP server (`memory`, `query`, `get_entity`, `propose`, `solve`, `ask_user`, `run_subagent`), MCP client (not wired up yet), CLI (`hn` as a client of the running hostd: questions both ways, approvals, rules, agents, memory, status; `hn setup` and `hn replay`) and transport (local clients, which can also read a surface of the app) active, other modules stub

## Purpose

hostd: harness kernel plus store, vault, registry, egress, scheduler, launcher, node MCP server, MCP client, transport, bundle, update, CLI. The only process holding secrets, the DB and the network.

## Owns / does not own

Owns: all trusted state and policy enforcement. Does not own: model calls, agent loops, pack/skill parsing (agentd, jailed).

## May import / must not import

May import: spec-schema, validate, protocol, spec-runtime, specs, log; npm only from deps.allowlist.json (C-05). Must not import: harness-core, llm, pack-format, any agent SDK (C-05); another app (C-24). .dependency-cruiser.cjs is authoritative.

## Invariants

- NEVER open sockets outside src/egress/ (C-03), except the local endpoint in `src/transport/socket.ts`, by its path (ADR-0046). Every request goes through `Egress`, which logs it in `egress_log` first; only it adds a token (C-21). Model providers come only from `model-providers.json` in the data directory, with a vault reference and never a key (ADR-0047).
- NEVER spawn children outside src/launcher/ via hn-jail; sandbox fails closed (C-06, C-07). A child is the socket that `launch()` or `launchServer()` returned, never what a message says (C-09).
- MUST be the only MCP client (C-02).
- MUST evaluate hooks/permissions here only, tighten-only, fail closed (C-12). Every tool call goes through `src/harness/dispatch`; a tool's risk and data class come from the host's tables (C-10, C-13). `Sessions` owns the Dispatch; a tool result is `trusted` only when the user or the host alone wrote it (C-19, ADR-0043).
- NEVER parse untrusted pack/skill files in-process (C-30). `src/registry/core-pack.json` comes from `pnpm specs:gen`; never edit it (ADR-0016). Only `src/cli` marks a brief as typed by the user (C-19).
- ONLY `src/store` opens the database; it never falls back to an unencrypted or new one (C-01). Values go in as parameters, never inside SQL text (C-21).
- ONLY `src/vault` uses the OS keychain (`Bun.secrets`). Secrets stay `Redacted`, live in the `vault` table and never enter the event log (C-21, ADR-0037).
- Entity state changes only through `EventLog.append`; projectors read events only, so replay gives the same state hash (ADR-0036). Registry objects change only through `Registry`; only `active` ones are in force (ADR-0038). Queries and surfaces come only with the app, and reading one writes nothing (ADR-0010). The user changes only their own rules and agents, after a preview (ADR-0050). Migrations are expand-only and never edited after release (C-17), and only `openStore` runs them, with a snapshot it can go back to (ADR-0048); `bun:ffi` stays in `src/store` (ADR-0033).

## Commands

- `pnpm --filter @hn/host typecheck|test|lint`
- `pnpm --filter @hn/host native` builds SQLite (once; needs bash, curl, unzip, a C compiler). `test` and `build` run it.
- `bun apps/host/src/main.ts` is hostd; with a command, such as `ask <text>` or `approvals`, it is `hn` ([dev-setup](../../docs/guides/dev-setup.md)). `pnpm --filter @hn/host demo` runs the M1 demo in the real jail (needs `HN_JAIL_BIN` and `HN_TEST_CGROUP`). `self-test` checks encryption, FTS5 and sqlite-vec.

## Tests

Vitest, colocated `src/**/*.test.ts`. Code that needs `bun:ffi` is tested in `*.bun.test.ts` with `bun test`. The launcher's tests need Linux or macOS, except `launcher/windows.*`; `HN_JAIL_BIN=<path of hn-jail>` with `HN_TEST_CGROUP=<empty delegated cgroup v2>` adds the ones in the real jail (see the `jail` CI job).

## Read first

docs/architecture/01-trust-zones-and-processes.md, 04, 07; ADR-0002, ADR-0003
