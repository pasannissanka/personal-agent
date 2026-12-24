# @hn/evals

Eval harness for everything a model reads: prompts in `packs/core`, tool descriptions generated from
`@hn/spec-schema`, and the model routing config. Decision record: ADR-0026 (eval gating and recorded
responses); tiers and routing: ADR-0025. Status: **skeleton**. The commands, the checks of cases
and thresholds and the budget stop work. Nothing is recorded or scored yet: the recorder is WS11-P1-03, and each scorer
comes with its suite. Until then `eval:replay` names the PR thresholds that it did not measure, and it fails when a suite
has cassettes that no scorer reads. `pnpm test` runs the same check on every PR; CI has no `eval:replay` step of its own
yet, only the nightly run has.

## Two gates, never blurred

| Mode                               | Runs                     | Checks                                                                         | Keys | Blocks merge                                             |
| ---------------------------------- | ------------------------ | ------------------------------------------------------------------------------ | ---- | -------------------------------------------------------- |
| Replay (`pnpm eval:replay`)        | every PR, forks included | our code paths: parsing, validator, repair loop, dispatch, clearance stripping | none | yes                                                      |
| Live (`pnpm eval:record`, nightly) | `main` only, maintainer  | model quality against `thresholds.json`                                        | yes  | no (plan); release tags need a green live run (proposed) |

A cassette key is `sha256(promptHash, toolSchemaHash, modelId, normalized messages)`. Any prompt-surface
change is a replay **miss**, which fails with "prompt surface changed; a maintainer runs `pnpm eval:record`".
Never `pull_request_target` with keys. A model ID change in the routing config needs a maintainer
`workflow_dispatch` live run before merge.

## Layout

```
thresholds.json        suite/metric/op/value/gates/source (plan | council | proposed)
src/                   commands (`main.ts`), case and threshold checks, budget stop
suites/<suite>/        README + *.jsonl cases (all synthetic, C-28)
cassettes/<suite>/     recorded responses, written only by the recorder
cassettes/synthetic/   hand-written bad responses to exercise repair ("synthetic": true)
baselines/<suite>.json last accepted scores, committed with the sha they came from
```

Suites: routing, pack-architect, proposals, merge, surfaces, reader (P5), retrieval, compaction, skills (v1.1).

## Scoring

Deterministic scorers only. No LLM judge is a gate in v1. Invented IDs are counted on raw model output.
A live run starts only with `HN_EVAL_MODE=live` and an `EVAL_BUDGET_USD`; 6 is the usual value, never a default. No
further case starts once it is spent, so the last case can go over it. The run then reports **incomplete**, never pass.

## Subjects

Main agent and pack-architect from `packs/core`; domain subagents only from the reference packs in
`specs/fixtures/packs/` (never bundled). User-generated subagents are not evaluated in the repo.
