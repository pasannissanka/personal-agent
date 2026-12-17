# @hn/evals

Eval harness for everything a model reads: prompts in `packs/core`, tool descriptions generated from
`@hn/spec-schema`, and the model routing config. Decision record: ADR-0026 (eval gating and recorded
responses); tiers and routing: ADR-0025. Status: **stub (P0)**; runner and ReplayProvider wiring land in P1 (WS11).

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
src/                   types now; runner, scorers, report, budget meter in P1
suites/<suite>/        README + *.jsonl cases (all synthetic, C-28)
cassettes/<suite>/     recorded responses, written only by the recorder
cassettes/synthetic/   hand-written bad responses to exercise repair ("synthetic": true)
baselines/<suite>.json last accepted scores, committed with the sha they came from
```
Suites: routing, pack-architect, proposals, merge, surfaces, reader (P5), retrieval, compaction, skills (v1.1).

## Scoring

Deterministic scorers only. No LLM judge is a gate in v1. Invented IDs are counted on raw model output.
Live runs stop at `EVAL_BUDGET_USD` (default 6, proposed); an exhausted budget reports **incomplete**, never pass.

## Subjects

Main agent and pack-architect from `packs/core`; domain subagents only from the reference packs in
`specs/fixtures/packs/` (never bundled). User-generated subagents are not evaluated in the repo.
