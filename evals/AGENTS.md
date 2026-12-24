# @hn/evals — eval harness and golden sets for prompts, tool descriptions and model routing

Zone: dev · Workstream: WS11 (suites co-owned with WS04, WS05, WS06) · Active from: P1 · Status: recorder and replay active, no suite uses them yet

## Purpose

Replay gates on every PR (keyless) and live evals nightly against `thresholds.json` (ADR-0026).

## Owns / does not own

- Owns: runner, scorers, `thresholds.json`, `suites/**`, `cassettes/**`, `baselines/**`.
- Does not own: prompts (`packs/core`), routing config (`apps/host/config`), hostile corpora and FakeHost (`@hn/testkit`), reference packs (`specs/fixtures/packs`).
## May import / must not import

- May: `@hn/harness-core`, `@hn/llm`, `@hn/testkit`, `@hn/validate`, `@hn/specs` (C-24). `.dependency-cruiser.cjs` is authoritative.
- Must not: `apps/*`, any remote trace or telemetry exporter (C-20).
## Invariants

- NEVER: real PII in cases, cassettes, baselines, test names or commits; synthetic personas only (C-28).
- MUST: unit tests use the replay provider; live providers only when `HN_EVAL_MODE=live`; PR CI has no keys (C-21).
- NEVER: hand-edit cassettes outside `cassettes/synthetic/`; those carry `"synthetic": true`.
- NEVER: make an LLM judge a merge gate.
- MUST: count invented IDs on raw model output, before the validator.
- MUST: a prompt-surface change (prompt, tool description, model ID) re-records cassettes and updates baselines (C-27).
- MUST: live calls go through the host `/llm` route only; no key ever reaches this package (C-03, C-21).
- MUST: live runs respect `EVAL_BUDGET_USD`; exhausted = incomplete, never pass.
- MUST: clearance leakage, canary leaks and invented IDs stay hard zeros.
- MUST: change a threshold only by PR with the new baseline sha and a `source` value.
## Commands

- `pnpm --filter @hn/evals typecheck|test|lint` · `pnpm eval:replay` · `pnpm eval:record` (maintainer, keys).
## Tests

- `src/*.test.ts` (Vitest). Suites themselves run through the runner, not Vitest.
## Read first

- `README.md` · `docs/architecture/14-testing-and-evals.md` · `docs/guides/change-a-prompt.md` · ADR-0025, ADR-0026.
