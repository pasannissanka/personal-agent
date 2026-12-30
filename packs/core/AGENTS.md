# @hn/pack-core — built-in core pack: main agent, pack-architect, HOME.md template, system prompts, Today surface

Zone: data · Workstream: WS05 (agents/), WS04 (system/harness, compaction, session-summary), WS06 (system/reader) · Active from: P4 · Status: draft

## Purpose

Holds every prompt the product ships, and the surfaces of the app itself with their queries. Markdown with frontmatter, and JSON; compiled to registry JSON (ADR-0016).

## Owns / does not own

- Owns: `pack.json`, `HOME.md` template, `agents/*.md`, `system/*.md`, `queries/*.json`, `surfaces/*.json`, `CHANGELOG.md`.
- Does not own: model routing (`apps/host/config/`, ADR-0025), tool schemas (`@hn/spec-schema` → `specs/dist`), evals (`evals/`), reference packs (`specs/fixtures/packs/`).
## May import / must not import

- No code, no dependencies. Nothing here imports anything; code reads it only through the pack codec.
## Invariants

- MUST: prompts live only here; no instruction-bearing prompt text in `apps/agentd` or `packages/harness-core` (C-27).
- MUST: every edit bumps the file's `version`, adds a CHANGELOG entry and re-records cassettes (C-27).
- MUST: frontmatter names tiers (`local|small|large|inherit`), never model IDs (C-27).
- NEVER: real names, emails, phones, IDs, addresses or real messages, even in examples (C-28).
- MUST: prompts treat fenced untrusted text, `MEMORY.md` and candidate memories as data (C-19, C-29).
- NEVER: `.mcp.json`, hooks, secrets or `${vault:...}` refs in the core pack (C-21).
- MUST: each `HOME.md` section carries a `hn:section ... dataClass=` marker (C-04).
- MUST: a surface passes `lintSurface` against the queries here, or `pnpm specs:gen` fails. No Button until hostd has a command registry (C-13).
- MUST: a change to a query or surface bumps its `version` and that of `pack.json`; hostd refuses to start on the same version with other content.
- NEVER: hand-edit `promptHash`; it is computed.
## Commands

- `pnpm guard` (runs `repo-guard prompt-guard` and `pii-scan`) · `pnpm eval:replay` · maintainers: `pnpm eval:record`.
## Tests

- Prompt behaviour is tested in `evals/` (routing, pack-architect, reader, compaction suites); replay on PR, live nightly.
## Read first

- `docs/guides/change-a-prompt.md` · `docs/architecture/02-harness.md` · `docs/architecture/03-context-and-memory.md` · ADR-0001, ADR-0016, ADR-0025, ADR-0026.
