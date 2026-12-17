# @hn/tool-gh-bootstrap — plan files to GitHub labels, milestones, issues

Zone: dev · Workstream: WS10 (with WS00) · Active from: P0 · Status: working tool

## Purpose

Turn `.github/labels.yml`, `docs/plan/phases.yml` and the `tasks:` front matter in `docs/workstreams/WS*.md` into GitHub labels, milestones and issues, and optionally apply rulesets.

## Owns / does not own

Owns the GitHub sync only. Does not own the plan content (WS00, `docs/plan/**`, `docs/workstreams/**`).

## May import / must not import

Node built-ins only (`node:*`). No npm runtime dependencies (C-25). No `@hn/*` imports.

## Invariants

- Dry run is the default; nothing changes without `--apply`.
- Idempotent: re-running never duplicates issues (body marker `<!-- hn-task: ID -->`).
- Never reads or prints secrets; relies on the user's `gh auth` session (C-21).
- `--rulesets` makes `ci-ok` the only required check (ADR-0031).

## Commands

- `pnpm --filter @hn/tool-gh-bootstrap test`
- `pnpm --filter @hn/tool-gh-bootstrap typecheck`
- `pnpm gh:bootstrap` (dry run from the repo root)

## Tests

`node --test` over `src/*.test.ts`: YAML subset parser and plan loading.

## Read first

docs/workstreams/README.md, docs/plan/phases.yml, ADR-0031.
