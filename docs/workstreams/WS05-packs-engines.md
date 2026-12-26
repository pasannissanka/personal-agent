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

- **hostd's side of `solve`** has no card yet; it belongs to step A2. It must check a result against its request, limit bytes and time, treat any other result as a failure, and give the result the strictest data class of the rows that the request came from (C-04).

## Risks

R7 (owner). Open questions: pack logic language (ADR-0028), work-todos ranking engine, `core.PackDraft` schema, pack-architect tool names.
