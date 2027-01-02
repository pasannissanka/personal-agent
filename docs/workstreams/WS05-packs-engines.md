---
id: WS05
title: "Packs & engines"
lead_lens: "Oracle"
reviewers: [prompt-reviewer, spec-steward, test-author]
owns:
  - "packages/pack-format/**"
  - "packs/core/**"
  - "specs/fixtures/packs/**"
  - "crates/engined/**"
  - "evals/suites/pack-architect/**"
  - "evals/suites/routing/**"
  - "evals/suites/proposals/**"
depends_on: [WS01, WS04]
phases: [P1, P2, P3, P4, P5, P6]
tasks:
  - id: WS05-P1-01
    title: "engined skeleton"
    phase: P1
    depends_on: [WS00-P0-03, WS01-P2-02]
    paths: ["crates/engined/**"]
    acceptance:
      - "engined reads a solve request on stdin and writes the result on stdout using hn-specs types"
      - "engined checks what the Rust types do not: every limit of solve-request and its x-hn-refine rule; a request that breaks one is refused as invalid_request (test with the invalid fixtures and one over each limit)"
      - "engined reads no more than a fixed number of bytes, and writes nothing of a request to stderr (C-26)"
      - "cp_sat sits behind feature cpsat, off by default; the default build passes cargo check and cargo-deny (C-25)"
      - "Same input and seed give the same output (test)"
    gate: P4-GATE-02
    size: M
    security: false
  - id: WS05-P1-02
    title: "pack-format codec and core pack compiled to registry JSON"
    phase: P1
    depends_on: [WS01-P1-02, WS01-P1-03]
    paths: ["packages/pack-format/**", "packs/core/package.json", "specs/fixtures/packs/**"]
    acceptance:
      - "@hn/pack-format is a pure codec with no node: or bun: imports (pnpm boundaries green)"
      - "packs/core compiles to registry JSON that @hn/validate accepts (ADR-0016)"
      - "decode(encode(x)) equals x on every pack fixture"
    gate: P4-GATE-04
    size: M
    security: false
  - id: WS05-P2-01
    title: "Main agent prompt matches the built tools"
    phase: P2
    depends_on: []
    paths: ["packs/core/**", "apps/host/src/registry/core-pack.json", "apps/host/src/registry/core-pack.bun.test.ts", "tools/codegen/src/core-pack.test.ts", "evals/suites/routing/**"]
    acceptance:
      - "The coordinator names no tool that hostd does not offer; a check fails when it does"
      - "It saves a fact that the user states with memory and confirms it briefly, and answers directly when no listed subagent fits"
      - "No example can be mistaken for the user's own words, and answers do not mention fences or tool errors"
      - "Prompt and pack version are raised, with a CHANGELOG entry (C-27)"
      - "The PR reports how often 'gym is at 15:30 on weekdays' was really saved in 10 runs each on a 3B and an 8B local model, before and after; information for the reviewer, not a gate (ADR-0026)"
    gate: P2-GATE-05
    size: S
    security: false
  - id: WS05-P2-02
    title: "engined with CP-SAT"
    phase: P2
    depends_on: [WS05-P1-01]
    paths: ["crates/engined/**", "Cargo.toml", "Cargo.lock", "deny.toml", ".github/workflows/ci.yml", "docs/adr/**", "docs/guides/dev-setup.md"]
    acceptance:
      - "First, within a day: CI on Linux builds engined with the cpsat feature from a pinned OR-tools with a checked hash (C-25). If that fails, stop and tell the maintainer; the skeleton stays in use"
      - "The plan keeps every hard constraint, and the same request and seed give the same bytes (property tests, P4-GATE-02)"
      - "It says optimal only when the solver has proved it, and names the conflict when a required task finds no place"
      - "It stops at a limit that does not depend on the clock of the machine, and hostd's time limit stays above it"
      - "It runs under the engined profile of hn-jail with its limits on memory and processes (C-08)"
      - "The skeleton stays the default build until the feature is green in CI"
    gate: P4-GATE-02
    size: M
    security: false
  - id: WS05-P4-01
    title: "Main agent and day planner use the new tools"
    phase: P4
    depends_on: [WS02-P4-03, WS02-P4-04, WS02-P4-05, WS02-P4-06, WS04-P4-03]
    paths: ["packs/core/**", "specs/fixtures/packs/day-planner/**", "apps/host/src/registry/core-pack.json", "apps/host/src/cli/demo.bun.test.ts", "docs/guides/dev-setup.md"]
    acceptance:
      - "The prompt of the main agent covers query, get_entity, propose, ask_user, solve and when to start a subagent; version and changelog are bumped (C-27)"
      - "The day-planner fixture matches the agent spec and compiles to registry JSON. It is still never bundled"
      - "Exit test of step A2, in the real jail with a scripted model: a day planner is added, proposes a plan, solve places it, the user approves it with hn, and query shows the blocks"
      - "The same path is tried with a local 8B model and written up in the PR, also where it fails; the result is not a merge gate"
      - "Synthetic data only (C-28)"
    gate: P4-GATE-04
    size: M
    security: false
  - id: WS05-P3-01
    title: "The Today surface and its queries in the core pack"
    phase: P3
    depends_on: [WS02-P3-01]
    paths: ["packs/core/**", "packages/pack-format/**", "tools/codegen/**", "apps/host/src/registry/core-pack.json", "apps/host/src/registry/core-pack.bun.test.ts", "specs/fixtures/surface/**", "docs/architecture/05-registry.md"]
    acceptance:
      - "The core pack has the surface Today with three queries: the plan blocks of today, the shifts and appointments of today, and the open tasks. It uses only the 10 components that exist and has no button"
      - "Every pack feeds it, because it shows records and not the output of one agent. The day-planner pack stays a fixture and is never bundled"
      - "It passes `lintSurface` against the queries of the pack, and codegen fails when it does not. No prompt changes; the version of the pack and its changelog do"
      - "Drawn from synthetic records in light and dark: a full day, an empty day, a night shift over midnight and a block without a title (C-28)"
    gate: P3-GATE-02
    size: S
    security: false
  - id: WS05-P4-02
    title: "One check of queries and surfaces, for our packs and for generated ones"
    phase: P4
    depends_on: [WS05-P3-01]
    paths: ["packages/spec-runtime/**", "packages/validate/**", "apps/host/src/registry/**", "tools/codegen/**", "packs/core/**", "docs/architecture/05-registry.md", "docs/adr/**"]
    acceptance:
      - "hostd and codegen call one shared function for the combined check of queries and surfaces. Today each has its own. Both refuse the same bad fixtures (test)"
      - "It gives every finding with its path and a code, so that a later pack-architect can repair exactly that place"
      - "codegen fails when the content of a core query, surface or agent changes and its version does not"
    gate: P4-GATE-04
    size: S
    security: true
    labels: ["risk:security"]
  - id: WS05-P4-03
    title: "The day planner as a real pack"
    phase: P4
    depends_on: [WS02-P4-09]
    paths: ["specs/fixtures/packs/**", "packages/pack-format/**", "tools/codegen/**", "apps/host/src/cli/**/*.test.ts", "docs/guides/dev-setup.md", "docs/architecture/05-registry.md"]
    acceptance:
      - "The day-planner fixture has its agent, a query and a surface for the week, and compiles to the file that `hn packs add` takes. CI fails when that file is out of date"
      - "The guide uses `hn packs add` in place of `hn agents add`. A node that has the agent from before is told what to do"
      - "Test in the real jail: the pack is added, makes a plan, is raised by a version, goes back and is removed. The blocks of the plan are still there"
      - "It is still never bundled with the app"
    gate: P4-GATE-04
    size: M
    security: true
    labels: ["risk:security"]
---

# WS05 Packs & engines

**Mission:** use cases arrive as packs, not code: the core pack, the pack-architect that drafts packs, the two golden reference packs, and the `engined` solver that decides while LLMs explain.

## Owns

`@hn/pack-format`, `packs/core` (the only home of prompts, C-27), `specs/fixtures/packs/{day-planner,work-todos}`, `crates/engined`, and the pack-architect, routing and proposal eval suites.

## Depends on

WS01 (registry kinds, validator), WS04 (main agent and subagents from P4). Lane E (engined) runs from P1 without waiting on WS04.

## Deliverables by phase

| Deliverable | Content                                                                                                             | Acceptance                               |
| ----------- | ------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| WS05-P1     | engined skeleton; pack-format codec; core pack compiled to registry JSON                                            | Advances `P4-GATE-02`, `P4-GATE-04`      |
| WS05-P2     | Main agent prompt that matches the built tools; CP-SAT over stdio under the engined jail profile (no network, C-08) | Solver property tests in the rust job    |
| WS05-P3     | `specs/fixtures/packs/day-planner` reference pack; 40 golden intents and routing cases written before P4 features   | M3 demo runs on the hand-written pack    |
| WS05-P4     | pack-architect prompt v1.0 with validator and repair loop (2 passes max); engined CP-SAT behind `solve`             | `P4-GATE-01`, `P4-GATE-02`               |
| WS05-P5     | `specs/fixtures/packs/work-todos` reference pack (priority-ranking engine question settled first)                   | Pack validates; M5 demo                  |
| WS05-P6     | Eval stability; the pack-architect reproduces both reference packs                                                  | `P6-GATE-04`, `P6-GATE-05`, `P6-GATE-07` |

## Constraints touched

C-08, C-11, C-15, C-27, C-28, C-30.

## ADRs

ADR-0004, ADR-0016, ADR-0021, ADR-0026, ADR-0028 (decided before P4).

## Done when

Both reference packs run end to end on Android and the pack-architect reproduces each, validator-equivalent, from its golden intent (v1 product exit criteria).

## Open items

- **hostd's side of `solve`** is card `WS02-P4-05`. It must check a result against its request, limit bytes and time, treat any other result as a failure, and give the result the strictest data class of the rows that the request came from (C-04).

## Risks

R7 (owner). Open questions: pack logic language (ADR-0028), work-todos ranking engine, `core.PackDraft` schema, pack-architect tool names.
