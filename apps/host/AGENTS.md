# @hn/host — hostd: harness kernel plus store, vault, registry, egress, scheduler, launcher, node MCP server, MCP client, transport, bundle, update, CLI

Zone: trusted-host · Workstream: WS02 · Active from: P1 · Status: stub

## Purpose

hostd: harness kernel plus store, vault, registry, egress, scheduler, launcher, node MCP server, MCP client, transport, bundle, update, CLI. The only process holding secrets, the DB and the network.

## Owns / does not own

Owns: all trusted state and policy enforcement. Does not own: model calls, agent loops, pack/skill parsing (agentd, jailed).

## May import / must not import

May import: spec-schema, validate, protocol, spec-runtime, specs, log; npm only from deps.allowlist.json (C-05). Must not import: harness-core, llm, pack-format, any agent SDK (C-05); another app (C-24). .dependency-cruiser.cjs is authoritative.

## Invariants

- NEVER open sockets outside src/egress/ (C-03).
- NEVER spawn children outside src/launcher/ via hn-jail; sandbox fails closed (C-06, C-07).
- MUST be the only MCP client (C-02).
- MUST evaluate hooks/permissions here only, tighten-only, fail closed (C-12).
- NEVER parse untrusted pack/skill files in-process (C-30).

## Commands

- `pnpm --filter @hn/host typecheck|test|lint`

## Tests

Vitest, colocated `src/**/*.test.ts`. Stub test asserts PACKAGE_NAME only.

## Read first

docs/architecture/01-trust-zones-and-processes.md, 04, 07; ADR-0002, ADR-0003
