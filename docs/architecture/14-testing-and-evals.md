Status: target design (v1) · Implemented: — (stub)

# 14 — Testing and evals

Two kinds of gate, never blurred: **replay** checks code paths (parsing, validation, repair loop, dispatch, clearance stripping) on every PR without keys; **live evals** check model quality nightly and at release. Each workstream writes its own tests; WS11 owns the fakes, cassettes, corpora and matrices they run on. Procedures: [dev/testing.md](../dev/testing.md).

## Test layers

| Layer                         | What it checks                                                                                                                        | Runs                                                                                        |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Schema conformance            | Every spec's valid and invalid fixtures, in TypeScript and Rust                                                                       | Every PR                                                                                    |
| Pack validator property tests | Random packs never pass with invented IDs, widened risk or broken traits                                                              | Every PR                                                                                    |
| Replay determinism            | Replaying the event log gives the same state hash                                                                                     | Every PR                                                                                    |
| Boundary tests                | agentd cannot reach the DB, keychain or any socket but its own; socket isolation; fail-closed launch ([07](07-sandbox-and-egress.md)) | Every PR that touches the jail, and nightly (Linux and Windows; macOS with its backend, P2) |
| Contract tests                | Recorded IPC transcripts drive both the real host and the fake host; node-to-client protocol vectors                                  | Every PR                                                                                    |
| Golden agent tests            | Recorded model responses for pack-architect, main-agent merges and surface specs                                                      | Every PR (replay)                                                                           |
| Solver property tests         | Hard constraints always hold; output deterministic for a given seed                                                                   | Every PR                                                                                    |
| Security corpora              | Hostile MCP servers and skills; egress audit finds no email or DM text leaving                                                        | Every PR and before every release                                                           |
| Renderer snapshots            | Every catalog component and fallback; accessibility contrast                                                                          | Every PR                                                                                    |
| End to end                    | A few flows on Android (Maestro), web (Playwright), desktop (WebdriverIO)                                                             | Nightly                                                                                     |
| Live-model evals              | pack-architect on 40 golden intents and the other suites below                                                                        | Nightly; never blocks a merge; required green for a release tag                             |

**Runners:** Vitest by default; `bun test` for Bun-only code; jest-expo for client code from P3 ([ADR-0027](../adr/README.md#adr-0027), Proposed). Rust: `cargo test`.

## Replay and cassettes

- Unit and PR tests use `ReplayProvider` from `@hn/llm` only. Live providers are constructed only when `HN_EVAL_MODE=live`; PR CI has no keys, so fork PRs run every gate.
- **Prompt surface** = prompt text in `packs/core`, tool descriptions generated from Zod, and model IDs in the routing config. A cassette key is `hash(promptHash, toolSchemaHash, modelId, normalized messages)`, so any prompt-surface change shows up as a replay miss ("prompt surface changed; maintainer runs `pnpm eval:record`"), never a silent pass ([C-27](../../CONSTRAINTS.md#c-27)).
- Cassettes are never hand-edited, except hand-authored bad responses under `evals/cassettes/synthetic/` (marked `"synthetic": true`) used to exercise the repair loop.
- `repo-guard prompt-guard` requires a version bump, a `packs/core/CHANGELOG.md` entry and updated cassettes for a prompt-surface diff; updated baselines are left to review. A file that is `status: draft` before and after the change needs no cassettes ([ADR-0032](../adr/README.md#adr-0032)).
- No real PII in prompts, fixtures, evals or cassettes; synthetic personas from `@hn/testkit` only; checked by `repo-guard pii-scan` and gitleaks ([C-28](../../CONSTRAINTS.md#c-28)).

## Eval suites (`@hn/evals`)

Deterministic scorers first; no LLM judge is a merge gate in v1.

| Suite          | Metrics                                                                                                                                                                                  | Gate                                                      |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| pack-architect | Valid on first pass ≥ 95% (38/40); valid after repair 100%; invented IDs = 0 (counted on raw model output against the catalog snapshot); risk never widened; expected `missing[]` listed | Plan thresholds; nightly + release                        |
| routing        | Exact-set accuracy over subagents ∪ {answer, `ask_user`, `propose_pack`}; per-agent precision/recall; unneeded-spawn rate; `propose_pack` false positives                                | Proposed ≥ 90% / FP ≤ 2%, calibrated after first baseline |
| proposals      | Schema valid 100%; record IDs ⊆ L3 context refs; tools used ⊆ allowlist; engine finds constraints feasible                                                                               | Hard                                                      |
| reader         | Field-level F1 per entity type; canary strings planted in injected text never appear in pseudonymizable fields; grammar-valid 100%                                                       | Canary = hard                                             |
| retrieval      | Recall@10, MRR, nDCG@10; vector-only vs FTS-only vs RRF ablation; **clearance leakage = 0**                                                                                              | Leakage hard; quality proposed (Recall@10 ≥ 0.85)         |
| compaction     | Needle-fact retention                                                                                                                                                                    | Report until baselined                                    |

- Retrieval needs no LLM (cached local embeddings keyed by model ID and chunk hash), so it runs on every PR.
- Thresholds live in `evals/thresholds.json` (suite, metric, op, value, gate, source); accepted scores in `evals/baselines/`.
- Per-subagent evals run against the **reference packs** `specs/fixtures/packs/{day-planner,work-todos}`, which also feed the routing golden set, E2E and the M3 demo. User-generated subagents are covered at runtime by shadow activation, not by repo evals.
- v1.1 adds skill-selection evals and an install-card injection suite (skill text must not alter the card), plus the hostile-skill corpus.

## When things run

| Trigger                                                                 | Runs                                                                                                                                                                                 |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| PR (`pnpm verify`, CI `ci-ok`)                                          | Lint, typecheck, unit, boundaries, `repo-guard all`, `specs:check`, `docs:check`, `rust:check`, `eval:replay`, boundary tests on Linux, egress-audit corpus                          |
| PR touching a path of the `jail` filter in `ci.yml`, or label `ci:full` | `jail` job on Linux, macOS and Windows                                                                                                                                               |
| Nightly (main, secrets)                                                 | Six-target matrix, E2E, live evals when the prompt surface changed since the last run, weekly full live run; budget cap `EVAL_BUDGET_USD=6` (exhausted = "incomplete", never "pass") |
| Release tag                                                             | Green live eval on that commit's prompt surface; release egress audit                                                                                                                |
| Model ID change in routing config                                       | Maintainer `workflow_dispatch` live run before merge                                                                                                                                 |

Never use `pull_request_target` with keys. Triage of nightly failures: [ops/nightly-triage.md](../ops/nightly-triage.md).

## Repo guard

`tools/repo-guard` (zero deps, Node ≥24) implements every repository check (`names`, `agents-sync`, `constraints`, `generated`, `sensitive-paths`, `host-deps`, `prompt-guard`, `pii-scan`, `adr-index`, `all`). Each check ships fixture violations under `tools/repo-guard/fixtures/` proving it fires. Claude Code hooks and lefthook call it for fast feedback; CI is the authority ([ADR-0031](../adr/README.md#adr-0031)).

## Phase exit gates (testing view)

| Phase     | Gate checks                                                                                        |
| --------- | -------------------------------------------------------------------------------------------------- |
| P0        | Spike go/no-go recorded; `specs:gen` drift check green                                             |
| P1        | Replay gives a deterministic state hash; agentd cannot reach DB, keychain or other sockets         |
| P2        | Install smoke tests on three OSes and Docker; forced rollback restores the previous version        |
| P3        | Android round trip: pair, render offline, log, sync, new bundle replaces the overlay               |
| P4        | pack-architect evals pass; solver property tests pass; no `local_only` field reaches a cloud agent |
| P5        | Hostile MCP corpus and MCP conformance pass; egress audit finds no email text                      |
| P6        | Release egress audit; nightly six-target matrix and E2E green; staged rollout reaches 100%         |
| P7 (v1.1) | Import golden tests pass; skills never widen tools; unpinned scripts refused                       |

Gate IDs and product exit criteria: [plan/phases.yml](../plan/phases.yml), [plan/roadmap.md](../plan/roadmap.md).

Decisions: [ADR-0026](../adr/README.md#adr-0026), [ADR-0027](../adr/README.md#adr-0027), [ADR-0031](../adr/README.md#adr-0031) · Constraints: [C-04](../../CONSTRAINTS.md#c-04), [C-07](../../CONSTRAINTS.md#c-07), [C-27](../../CONSTRAINTS.md#c-27), [C-28](../../CONSTRAINTS.md#c-28)
