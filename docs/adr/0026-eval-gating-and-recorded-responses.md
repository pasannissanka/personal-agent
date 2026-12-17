---

id: ADR-0026
title: Gate PRs on recorded model responses; run live evals nightly
status: Accepted
date: 2026-12-17
deciders: [maintainer]
source: Implementation doc › Testing strategy (golden agent tests, live-model evals); council round 1 (Oracle)
supersedes: []
constraints: [C-27, C-28]
tags: [evals, testing, prompts]
---

# ADR-0026: Gate PRs on recorded model responses; run live evals nightly

## Context

The plan sets agent gates (pack-architect 95% valid on first pass, 100% after repair, zero invented IDs; no `local_only` field reaching a cloud agent) but not how a PR learns it broke one. The repo is public: fork PRs get no secrets, so PR gates must run keyless. Prompt edits that merge on replays recorded against old prompts regress silently. Live evals without a cap cost money every night.

## Decision

PRs run **replay** against recorded responses (cassettes); live-model evals run **nightly** and never block a merge.

- The prompt surface (prompt text, tool descriptions generated from Zod, model IDs) is hashed into each cassette key: hash(promptHash, toolSchemaHash, modelId, normalized messages). A miss fails with "prompt surface changed; maintainer runs `pnpm eval:record`".
- PR hard gates (`pnpm eval:replay`): schema validity, zero invented IDs, zero clearance leakage, zero canaries, token budget per prompt; `repo-guard prompt-guard` requires a version bump, CHANGELOG entry and updated cassettes for any prompt-surface diff (C-27).
- Nightly (main only, secrets): live runs only when the prompt surface changed, plus a weekly full run, under a runner-enforced budget cap; an exhausted budget is "incomplete", never "pass". A release tag needs a green live run on its prompt surface.
- No LLM judge acts as a gate in v1. Never `pull_request_target` with keys. Prompts, fixtures, evals and cassettes contain no real PII (C-28).

## Options considered

| Option                                          | Pros                                                           | Cons                                      | Why not                |
| ----------------------------------------------- | -------------------------------------------------------------- | ----------------------------------------- | ---------------------- |
| Replay on PR, live nightly, budget cap (chosen) | Keyless, deterministic PR gate; drift visible as a replay miss | Maintainer must re-record                 | —                      |
| Live evals on every PR                          | Real model quality per PR                                      | Needs secrets (fork PRs), cost, flakiness | Unsafe and expensive   |
| LLM-as-judge gates                              | Scores open-ended output                                       | Non-deterministic gate                    | Not a merge gate in v1 |

## Consequences

- **Easier:** coding agents get a deterministic signal on every PR.
- **Harder:** cassettes and baselines are maintained artifacts; only `cassettes/synthetic/` is hand-edited.

## Revisit when

Nightly cost exceeds the budget routinely, or a deterministic scorer cannot judge a new suite.

## Links

[14-testing-and-evals](../architecture/14-testing-and-evals.md) · [change a prompt](../guides/change-a-prompt.md) · [ADR-0025](0025-model-tiers-and-routing-config.md) · [ADR-0027](0027-test-runners.md)
