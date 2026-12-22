# Change a prompt

How to change anything a model reads without a silent quality regression. Rules: C-27, C-28, C-29
(`CONSTRAINTS.md`). Decisions: ADR-0025 (model tiers and routing as host-owned config), ADR-0026 (eval
gating and recorded responses). Coding agents: use the `prompt-change` skill, then the
`prompt-reviewer` subagent.

## What counts as the prompt surface

| Surface                                                          | Where                                                                        | Version lives in                 |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------- | -------------------------------- |
| Agent prompts                                                    | `packs/core/agents/*.md`                                                     | the file's frontmatter `version` |
| System prompts (L0 harness, reader, compaction, session summary) | `packs/core/system/*.md`                                                     | frontmatter `version`            |
| HOME.md template                                                 | `packs/core/HOME.md`                                                         | header comment                   |
| Tool descriptions                                                | Zod in `packages/spec-schema` → `specs/dist` (generated, never hand-written) | spec-schema version              |
| Model IDs per tier                                               | `apps/host/config/model-routing.default.json`                                | `version` field                  |
| Reference-pack definitions                                       | `specs/fixtures/packs/*/agents/*.md`                                         | frontmatter `version`            |

Cassette keys hash the prompt, the tool schemas and the model ID, so any change above makes the
affected recordings miss. That is the point: nothing merges on a replay recorded against an old prompt.

## Semver for a prompt file

- **major:** output schema or contract changes (for example a field in `core.TurnResult`).
- **minor:** behaviour or instruction changes. Needs a live eval run before merge.
- **patch:** wording only. Still needs a replay re-record.

## Steps

1. Edit the file. Keep the section skeleton and the `<!-- guidance -->` comments. Name tiers
   (`local|small|large|inherit`), never model IDs. Examples use fictional values only (C-28).
2. Bump that file's `version`. One file per prompt; git is the history (no `v2.md` copies).
3. Add an entry to `packs/core/CHANGELOG.md` under the file's section:
   `- <version> · <date> · <what> · why: <reason> · eval: <suite>@<score> (baseline <sha>)`
   (`eval: pending` until the maintainer records).
   Reference packs and model routing have no section there; they need only the version bump.
4. `pnpm guard` — runs `repo-guard prompt-guard` and `pii-scan` (over `packs/**`, `evals/**`,
   `specs/fixtures/**`). `prompt-guard` checks the bump, the changelog entry and that cassettes were
   re-recorded. A file that is `status: draft` before and after the change needs no cassettes
   ([ADR-0032](../adr/README.md#adr-0032)). For any other file the cassette finding is expected, and CI stays red, until the
   maintainer commits the recordings (step 6). Not checked, so reviewers look: tool descriptions, model IDs
   outside frontmatter, whether the cassettes belong to the changed prompt, `eval:` scores and bump size.
5. `pnpm eval:replay` — expect misses only in the suites your change affects.
6. Open the PR. List the suites to re-record. A maintainer runs `pnpm eval:record` locally or via
   `workflow_dispatch` (keys never reach PR CI, and never `pull_request_target`), commits cassettes and
   `evals/baselines/`, and fills in the `eval:` score.
7. Minor or major bumps and model ID changes: the maintainer also runs the live suites and pastes the
   scores against `evals/thresholds.json`.

## What CI does

| When                      | Mode                                                                                            | Blocks merge                                     |
| ------------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| Every PR (forks included) | replay, keyless; hard zeros on invented IDs, clearance leakage, reader canaries                 | yes                                              |
| Nightly on `main`         | live, only when the prompt surface changed, plus a weekly full run; capped by `EVAL_BUDGET_USD` | no (plan); regressions update one tracking issue |
| Release tag               | live run on that commit's prompt surface must be green (proposed)                               | blocks the release                               |

## Never

- Put prompt text in `apps/agentd` or `packages/harness-core` (C-27).
- Hand-edit a recorded cassette; only `evals/cassettes/synthetic/` is hand-written.
- Use an LLM judge as a merge gate.
- Feed untrusted text into a prompt except through `fenceUntrusted()` (C-29).

Read next: `docs/architecture/02-harness.md`, `docs/architecture/03-context-and-memory.md`,
`docs/architecture/14-testing-and-evals.md`, `evals/README.md`, `packs/core/README.md`.
