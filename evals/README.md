# @hn/evals

Eval harness for everything a model reads: prompts in `packs/core`, tool descriptions generated from
`@hn/spec-schema`, and the model routing config. Decision record: ADR-0026 (eval gating and recorded
responses); tiers and routing: ADR-0025. Status: **recorder and replay work, but
no suite uses them yet**. A suite is recorded and replayed once its owner adds the code that runs its cases to `SUBJECTS`
in `src/repository.ts`. From then on every case of the suite needs a recording. `pnpm test` runs the same
replay as `pnpm eval:replay`, but Turbo skips it on a PR that changes only a prompt, a recording or the routing file. So
CI needs an `eval:replay` step of its own before the first suite is recorded (WS11-P1-04); only the nightly run has one.

A subject only says whether a case passed. Nothing counts invented ids, leaks or tokens yet, so `eval:replay` names the PR
thresholds that it did not measure. A pass does not cover those: the owner of a suite adds their scores with it.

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
src/                   commands (`main.ts`), recorder, replay, case and threshold checks, budget stop
suites/<suite>/        README + *.jsonl cases (all synthetic, C-28)
cassettes/<suite>/     <case id>.json: the recorded calls of one case, written only by the recorder
cassettes/synthetic/   hand-written bad responses to exercise repair ("synthetic": true)
baselines/<suite>.json last accepted scores, committed with the sha they came from
```

Suites: routing, pack-architect, proposals, merge, surfaces, reader (P5), retrieval, compaction, skills (v1.1).

## Scoring

Deterministic scorers only. No LLM judge is a gate in v1. Invented IDs are counted on raw model output.
A live run starts only with `HN_EVAL_MODE=live` and an `EVAL_BUDGET_USD`; 6 is the usual value, never a default. No
further call starts once it is spent, so only the last call can go over it. Costs are counted from the token counts of
the answers and the prices in the routing file; a call that failed counts as nothing, and the run ends there. The run then reports **incomplete**, never pass.

## Recording

`pnpm eval:record` sends every call through the `/llm` route of hostd, which adds the key: evals never have one (C-21).
Fallbacks are off, so a cassette always names the model that answered. Only a case that passes is written; one that fails
or stops keeps its old file, and the report names it. The recorder writes no scores or baselines yet. Check the result with `pnpm guard` (`pii-scan`, C-28) and `pnpm eval:replay`.

Today the command calls nothing and says why: the routing file is a draft, no suite has a subject, and hostd has no way in
for evals yet. That is card WS11-P1-04.

## Subjects

Main agent and pack-architect from `packs/core`; domain subagents only from the reference packs in
`specs/fixtures/packs/` (never bundled). User-generated subagents are not evaluated in the repo.
