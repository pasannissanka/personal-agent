# @hn/repo-guard — every repository check, one implementation

Zone: dev · Workstream: WS00 (P1+ checks: WS11) · Active from: P0 · Status: active

## Purpose

Mechanical guardrails cited by CONSTRAINTS.md: retired names, AGENTS/CLAUDE sync, constraint enforcers, generated drift (C-18), sensitive paths and CODEOWNERS, host deps (C-05), fixture-refs (C-24), ADR index, prompt-guard (C-27), pii-scan (C-28).

## Owns / does not own

Owns: `src/checks/*`, the CLI (`src/main.ts`), hook logic (`src/hooks.ts`), path policy (`src/policy.ts`). Does not own: the lists it reads (`.github/sensitive-paths.txt`, `docs/glossary.md`, `CONSTRAINTS.md`, `apps/host/deps.allowlist.json`) or `.claude/hooks/*.mjs` (thin, human-edited wrappers).

## May import / must not import

Node built-ins only; no npm runtime deps, no `@hn/*` (C-24, C-25). Relative imports use `.ts` extensions; erasable TypeScript only (no enums, namespaces, parameter properties): it runs with type stripping.

## Invariants

- MUST ship a failing fixture (`fixtures/<check>/bad`) and a passing one for every check; a guard without one proves nothing.
- MUST print the C-ID and the fix command for every failure; exit 1 on violations, 2 on usage errors.
- MUST skip (not fail) when an input file does not exist yet, unless `--strict`.
- NEVER weaken a check to make a PR pass; this dir is a sensitive path (C-24, C-25). Tighten freely.
- Parsers tolerate formatting (tables, backticks, front matter) and fail on missing meaning, not style.
- `guard-paths` fails closed; the other hooks fail open. CI decides.

## Commands

- `pnpm --filter @hn/repo-guard test|typecheck|lint`
- `node tools/repo-guard/src/main.ts all` (= `pnpm guard`); `adr-index --write` and `codeowners --write` regenerate.

## Tests

`node:test` in `src/*.test.ts`; `hooks.test.ts` replays `fixtures/hooks/cases.json` through `.claude/hooks/*.mjs`. `boundary-fixtures.test.ts` runs the real `.dependency-cruiser.cjs` and `biome.json` on a temp copy of `fixtures/boundaries/{depcruise,biome}/tree` (one file per case, first line `// expect: <rules> | none`) and fails on a rule, CONSTRAINTS.md Biome row or registered GritQL plugin (`biome-plugins/*.grit`, cases name `plugin/<name>`) without a case. New check: `src/checks/<name>.ts`, `src/commands.ts`, `src/main.ts` (with a FIX hint), fixtures, tests.

## Read first

ADR-0031; CONSTRAINTS.md ("How the file is checked"); docs/guides/add-a-constraint.md; docs/dev/testing.md
