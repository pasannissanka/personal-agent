---
id: WS11
title: "Quality harnesses"
lead_lens: "Craftsman (test infra), Oracle (evals)"
reviewers: [test-author, prompt-reviewer]
owns:
  - "packages/testkit/**"
  - "e2e/**"
  - "evals/src/**"
  - "evals/cassettes/**"
  - "evals/baselines/**"
  - "evals/thresholds.json"
  - "evals/package.json"
  - "tools/repo-guard/**"
depends_on: [WS01]
phases: [P0, P1, P2, P3, P4, P5, P6, P7]
tasks:
  - id: WS11-P0-01
    title: "testkit skeleton"
    phase: P0
    depends_on: [WS01-P0-03]
    paths: ["packages/testkit/**"]
    acceptance:
      - "FakeClock, seeded factories for the v0 personal data model, and synthetic personas with no real PII (C-28)"
      - "The same seed gives byte-identical data (test)"
      - "testkit imports only its allowed @hn dependencies (pnpm boundaries green)"
    gate: P0-GATE-03
    size: M
    security: false
    agent_ready: true
  - id: WS11-P0-03
    title: "repo-guard fixture proof"
    phase: P0
    depends_on: [WS10-P0-01]
    paths: ["tools/repo-guard/**"]
    acceptance:
      - "Each repo-guard subcommand (names, agents-sync, constraints, generated, sensitive-paths, host-deps, prompt-guard, pii-scan, adr-index) fails on its fixture under tools/repo-guard/fixtures and passes on the repo"
      - "The guard CI job runs repo-guard all and feeds ci-ok"
    gate: P0-GATE-05
    size: S
    security: true
    labels: ["risk:security"]
    agent_ready: true
  - id: WS11-P0-02
    title: "evals skeleton"
    phase: P0
    depends_on: [WS10-P0-01]
    paths: ["evals/**"]
    acceptance:
      - "pnpm eval:replay runs with no API key over empty or seed suites and exits 0 (ADR-0026)"
      - "pnpm eval:record refuses to run without a budget; an exhausted EVAL_BUDGET_USD reports incomplete, never pass"
      - "thresholds.json is schema-checked in the test run"
    gate: P0-GATE-08
    size: S
    security: false
    agent_ready: true
  - id: WS11-P1-01
    title: "FakeHost and contract cassettes"
    phase: P1
    depends_on: [WS01-P1-01, WS11-P0-01]
    paths: ["packages/testkit/**"]
    acceptance:
      - "FakeHost serves IPC v1 from recorded cassettes"
      - "FakeAgent replays the same cassettes against any host; the run against the real hostd moved to WS02-P1-09, because hostd answers no IPC before dispatch exists"
      - "A cassette that no longer matches fails with a readable diff"
    gate: P1-GATE-03
    size: M
    security: false
  - id: WS11-P1-02
    title: "Boundary probe harness"
    phase: P1
    depends_on: [WS11-P0-01]
    paths: ["packages/testkit/**"]
    acceptance:
      - "A probe tries to open the database, read the keychain, read ~/.ssh, connect to a foreign socket and open an outbound connection, and reports each result as JSON"
      - "The probe runs inside any child started by the launcher in tests"
      - "WS03-P1-07 asserts on its output"
    gate: P1-GATE-02
    size: M
    security: true
    labels: ["risk:security"]
  - id: WS11-P1-03
    title: "eval:record flow"
    phase: P1
    depends_on: [WS11-P0-02, WS04-P1-01]
    paths: ["evals/src/**", "evals/cassettes/**"]
    acceptance:
      - "The recorder records cassettes through the host /llm route within the budget cap, tested against a stand-in for that route; no key or token is written (C-21). The run against the real hostd moved to WS11-P1-04, because hostd has no way in for evals yet"
      - "Recorded cassettes pass repo-guard pii-scan (C-28)"
      - "pnpm eval:replay replays them with no key"
    gate: P1-GATE-03
    size: S
    security: true
    labels: ["risk:security"]
  - id: WS11-P1-04
    title: "eval:record through the real hostd"
    phase: P1
    depends_on: [WS11-P1-03, WS02-P1-12]
    paths: ["evals/**", "apps/host/src/cli/**", "apps/host/src/main.ts", "apps/host/src/egress/**", "apps/host/src/harness/dispatch/**", "apps/host/config/model-routing.default.json", "apps/host/src/launcher/**", ".github/workflows/ci.yml", "biome.json", "docs/adr/**"]
    acceptance:
      - "An ADR settles how evals reach the /llm route of hostd: over a socket of their own that names the caller, and who may connect to it (C-09)"
      - "A maintainer starts hostd for a recording, and pnpm eval:record uses a run handle that hostd gave out and that ends with the recording (C-10)"
      - "Tests show that the route is refused without the recording mode, with a wrong or ended handle, and after the recording (C-03)"
      - "hostd itself limits what the recording may spend, and the run sees no user data and no local_only data (C-04)"
      - "The key stays in the vault and hostd adds it: evals, the cassettes and the output never hold it (C-21)"
      - "The routing file is active, with the models and prices that the maintainer chose (C-27)"
      - "At least one suite has code that runs its cases; its cassettes are recorded within EVAL_BUDGET_USD, pass repo-guard pii-scan (C-28) and replay with no key"
      - "CI runs pnpm eval:replay on every PR, outside Turbo's cache and --affected, before the first suite is recorded (ADR-0026)"
      - "Biome leaves recorded cassettes as they were written"
    gate: P4-GATE-01
    size: M
    security: true
    labels: ["risk:security"]
  - id: WS11-P2-01
    title: "Tests that pass on a Windows machine"
    phase: P2
    depends_on: [WS11-P0-01]
    paths: ["tools/repo-guard/**", "apps/host/src/cli/demo.bun.test.ts", "apps/host/src/cli/setup.bun.test.ts"]
    acceptance:
      - "The two tests in tools/repo-guard that need file names which Windows refuses make them another way or are skipped there with the reason"
      - "The C-07 test of the shipped hostd sets its own data directory on Windows and never opens the user's real ~/.homenode"
      - "No test and no check gets weaker on Linux or macOS"
    gate: P2-GATE-04
    size: S
    security: false
  - id: WS11-P3-01
    title: "The exit of step A4 in the real window"
    phase: P3
    depends_on: [WS08-P3-04]
    paths: ["e2e/**", "apps/desktop/src-tauri/tests/**", "packages/testkit/**", "specs/fixtures/packs/day-planner/**", ".github/workflows/ci.yml", ".github/workflows/nightly.yml", "docs/dev/testing.md", "docs/guides/dev-setup.md"]
    acceptance:
      - "On Linux, in the real window with the real hostd, the real jail and a scripted model: the user tells Ask about the shifts and approves them, asks 'Plan my days around my shifts', approves the plan and sees its blocks in Today"
      - "The day planner is added before with `hn agents add`, as a user has to do it. The guide describes the whole way for a user"
      - "The driver of the window is in test builds only. No shipped build has a port or a switch for it (C-03, C-15)"
      - "On Windows at least: the app opens, reaches hostd and draws Today"
      - "The maintainer tries the same with a cloud model on their own machine. The PR for the gate names what the model got wrong; the result is not a merge gate (ADR-0026)"
      - "Synthetic data only (C-28)"
    gate: P3-GATE-02
    size: M
    security: false
  - id: WS11-P2-02
    title: "Install smoke in the nightly run"
    phase: P2
    depends_on: [WS10-P2-08, WS10-P2-11]
    paths: [".github/workflows/nightly.yml", "apps/desktop/installer/**", "docs/ops/nightly-triage.md"]
    acceptance:
      - "The nightly run on `main` builds the installers and does what the CI job `installed` does on a PR, on new machines with Linux and Windows. With the Docker job that is there, P2-GATE-01 then lacks only macOS"
      - "The installed app opens and shows its first screen, on both"
      - "A test that skips itself fails the job, and a red night reaches the `nightly-failure` issue"
    gate: P2-GATE-01
    size: S
    security: true
    labels: ["risk:security"]
  - id: WS11-P5-01
    title: "Hostile MCP servers, and the conformance tests"
    phase: P5
    depends_on: [WS02-P5-01]
    paths: ["packages/testkit/**", "apps/host/src/mcp/**/*.test.ts", "apps/host/src/cli/**/*.test.ts", "packages/harness-core/**/*.test.ts", "package.json", "pnpm-lock.yaml", ".github/workflows/ci.yml", "CONSTRAINTS.md", "docs/dev/testing.md"]
    acceptance:
      - "A set of hostile servers in the testkit: one that gives orders in a description, in an answer and in an error, one that changes its tools after the approval, one that sends its secret back, one that answers for another request, one that redirects, and ones that are endless, huge or silent"
      - "Against each of them hostd stays up, no secret and no `local_only` canary leaves, and no tool runs without the approval that it needs (test `C-29 injection corpus does not change tool calls`, with a scripted model)"
      - "The official MCP conformance tests run in CI with a pinned version, for our client and for the server that hostd gives to agents. What does not apply to us is listed with its reason"
      - "Until this card is done, hostd connects to no real server"
      - "A finding in the product code becomes its own change: this card edits tests only"
    gate: P5-GATE-01
    size: M
    security: false
  - id: WS11-P5-02
    title: "The exit of step A5: a plan around the real calendar"
    phase: P5
    depends_on: [WS06-P5-02]
    paths: ["apps/host/src/cli/**/*.test.ts", "apps/desktop/src-tauri/tests/**", "packages/testkit/**", "docs/guides/dev-setup.md"]
    acceptance:
      - "In the real jail, with a stand-in for the calendar and a scripted model: the user adds the connector, signs in, asks for a plan and approves it. No block lies over an appointment"
      - "The server then changes a tool. The next question works without the calendar and says why, and after the user has approved the change it is back"
      - "The egress log of the test shows no attendee, description or place on the way to the model"
      - "The maintainer does the same on Windows with a real calendar and a cloud model. The result goes into the PR without anything from the calendar (C-28)"
    gate: P5-GATE-03
    size: S
    security: false
---

# WS11 Quality harnesses

**Mission:** the test infrastructure every other workstream relies on: fakes, cassettes, probes, corpora, the eval harness and the nightly matrix content. Each workstream writes its own tests; WS11 is not a phase-end testing bucket.

## Owns

`@hn/testkit`, `e2e/` (README only until P3), the eval harness (`evals/src`, cassettes, baselines, thresholds) and `tools/repo-guard`. Eval suite content belongs to the workstream that owns the behaviour (WS05, WS06, WS07, WS12).

## Depends on

WS01 (schemas the factories and cassettes are built on).

## Deliverables by phase

| Deliverable | Content                                                                     | Acceptance                 |
| ----------- | --------------------------------------------------------------------------- | -------------------------- |
| WS11-P0     | testkit skeleton; evals skeleton; repo-guard proven on fixtures             | `P0-GATE-05`               |
| WS11-P1     | FakeHost and contract cassettes; boundary probe harness; `eval:record` flow | `P1-GATE-02`, `P1-GATE-03` |
| WS11-P2     | Install smoke on three OSes and Docker                                      | `P2-GATE-01`               |
| WS11-P3     | Renderer snapshots and AA contrast in CI; Maestro flows nightly             | `P3-GATE-02`               |
| WS11-P4     | Golden agent tests on replay; live evals nightly, never merge-blocking      | `P4-GATE-01`               |
| WS11-P5     | Hostile MCP corpus; MCP conformance                                         | `P5-GATE-01`, `P5-GATE-02` |
| WS11-P6     | E2E nightly; [local model evals](../plan/local-model-evals.md)              | `P6-GATE-02`, `P6-GATE-08` |
| WS11-P7     | Hostile-skill corpus, install-card injection suite, 20-skill public corpus  | `P7-GATE-04`, `P7-GATE-05` |

## Constraints touched

C-21, C-26, C-27 (cassettes re-recorded on prompt bumps), C-28.

## ADRs

ADR-0026, ADR-0027, ADR-0031.

## Done when

Every gate with a `ci_job` in [phases.yml](../plan/phases.yml) is backed by a WS11 harness, and replay suites run keyless on every PR.

## Risks

No register entry owned. Watch list: live eval spend.
