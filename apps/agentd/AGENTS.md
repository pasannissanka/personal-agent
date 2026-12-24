# @hn/agentd — agentd: the jailed agent runtime process

Zone: runtime · Workstream: WS04 · Active from: P1 · Status: loop v0; `main.ts` still refuses every run, because the host does not send the agent's definition yet

## Purpose

agentd: the jailed agent runtime process. Runs the loop, talks to hostd over one socket; src/import is the v1.1 jailed skill import worker.

## Owns / does not own

Owns: loop/, host-socket/, import/. Does not own: secrets, DB, keychain, policy, MCP clients.

## May import / must not import

May import: harness-core, llm, pack-format, validate, spec-schema, log. Must not import: protocol, host, any other app (C-24). .dependency-cruiser.cjs is authoritative.

## Invariants

- MUST hold no secrets, DB handle or keychain access (C-01).
- MUST reach the host through its single socket; identity = socket (C-09).
- MUST check the environment before any other module loads: `main.ts` imports the rest dynamically (C-01, C-07).
- MUST turn SDK tracing off before serving the host (C-20).
- A run leaves the run table before the host hears that it paused or finished; one run id is here at most once (C-10).
- NEVER spawn children; subagents are requested via the host (C-06, C-11).
- import/ runs jailed and emits JSON only (C-30).

## Commands

- `pnpm --filter @hn/agentd typecheck|test|lint`

## Tests

Vitest, colocated `src/**/*.test.ts`; `*.bun.test.ts` starts the real process under `bun test` and needs the Bun of `mise.toml`.
`HN_JAIL_BIN=<hn-jail binary>` with `HN_TEST_CGROUP=<cgroup v2 directory>` also runs it in the real jail (Linux).

## Read first

docs/architecture/02-harness.md, 01; ADR-0002, ADR-0005, ADR-0029
