---
id: WS00
title: "Program & docs"
lead_lens: "Strategist (plan), Chronicler (docs and ADRs)"
reviewers: [spec-steward]
owns:
  - "docs/plan/**"
  - "docs/workstreams/**"
  - "docs/adr/**"
  - "docs/architecture/**"
  - "docs/design/**"
  - "docs/guides/**"
  - "docs/dev/**"
  - "docs/README.md"
  - "docs/glossary.md"
  - "README.md"
  - "AGENTS.md"
  - "CLAUDE.md"
  - "CONTRIBUTING.md"
  - "CODE_OF_CONDUCT.md"
  - "LICENSE"
  - "NOTICE"
  - ".claude/**"
  - "templates/**"
depends_on: []
phases: [P0, P1, P2, P3, P4, P5, P6, P7]
tasks:
  - id: WS00-P0-01
    title: "Day-1 decisions and ADR-0003 criteria freeze"
    phase: P0
    depends_on: [WS10-P0-01]
    paths: ["docs/adr/0003-*.md", "docs/plan/**", "NOTICE", "LICENSE"]
    acceptance:
      - "Copyright holder decided and written into LICENSE and NOTICE, or the TODO in NOTICE kept with a linked open-question issue"
      - "Every entry in docs/plan/open-questions.md (v1 list) exists as a GitHub issue labelled open-question with its owner workstream"
      - "ADR-0003 go/no-go table, the six targets and the RSS budgets are committed on main before the first commit on spike/w1-host-runtime (git log shows the order)"
    gate: P0-GATE-01
    size: S
    security: false
  - id: WS00-P0-02
    title: "Record spike outcomes in ADR-0003 and ADR-0005"
    phase: P0
    depends_on: [WS02-P0-01, WS02-P0-02, WS04-P0-01, WS03-P0-01, WS10-P0-03]
    paths: ["docs/adr/**", "docs/plan/**"]
    acceptance:
      - "ADR-0003 has an evidence table with pass/fail, the measured number and the CI run URL for P0-SPK-a1, a2, a3, c and d on each target"
      - "ADR-0003 status is Accepted (go), Accepted with a recorded target drop signed off by the maintainer (partial), or Rejected with a new Accepted ADR for a Rust host behind the same IPC (no-go)"
      - "ADR-0005 records the agentd runtime (Bun or Node) chosen by P0-SPK-b"
      - "On no-go: phases.yml and milestones re-baselined (R1) and pnpm gh:bootstrap re-run"
    gate: P0-GATE-01
    size: S
    security: false
  - id: WS00-P0-03
    title: "P0 gate review"
    phase: P0
    depends_on: [WS00-P0-02, WS01-P0-05, WS03-P0-02, WS10-P0-02, WS10-P0-04, WS10-P0-05, WS10-P0-06, WS11-P0-01, WS11-P0-02, WS11-P0-03]
    paths: ["docs/plan/**", "docs/workstreams/**"]
    acceptance:
      - "/phase-status P0 shows P0-GATE-01 to P0-GATE-07 checked in STATUS.md, each with an evidence link"
      - "P1 task cards in docs/workstreams refreshed against the spike outcomes; every changed card is noted in the STATUS.md log"
      - "agent_ready: true set on P1 cards whose dependencies are clear; pnpm gh:bootstrap --apply run and P1 issues carry agent:ready"
      - "Risk register in milestones-and-risks.md reviewed; fired triggers filed as risk issues"
    gate: P0-GATE-08
    size: S
    security: false
  - id: WS00-P1-01
    title: "P1 gate review and P2 decomposition"
    phase: P1
    depends_on: [WS02-P1-12, WS03-P1-07, WS04-P1-03, WS06-P1-02, WS11-P1-03, WS10-P1-01]
    paths: ["docs/plan/**", "docs/workstreams/**"]
    acceptance:
      - "/phase-status P1 shows P1-GATE-01 to P1-GATE-06 checked in STATUS.md with evidence links; M1 demo recorded"
      - "P2 tasks of step A1 written into the workstream front matter; node tools/gh-bootstrap/src/main.ts --dry-run parses them; no issues are created, and later P2 cards are written with their step (maintainer, 2026-12-26)"
      - "Risk register and watch list reviewed; ADR-0028 decision scheduled before P4 starts"
    gate: P1-GATE-07
    size: M
    security: false
---

# WS00 Program & docs

**Mission:** keep one plan of record, one decision log and one status board true, so every agent session starts from the same facts and every phase ends with evidence, not opinion.

## Owns

Front matter `owns` is authoritative. In short: `docs/` (except `docs/ops/**` owned by WS10 and `docs/security/**` owned by WS03), root community files, `.claude/**`, `templates/**`. WS00 also runs the gate review at the end of every phase and the rolling-wave decomposition of the next phase.

## Depends on

Nothing upstream. Every workstream feeds its gate evidence into WS00.

## Deliverables by phase

| Deliverable | Content                                                                                                                    | Acceptance                                      |
| ----------- | -------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| WS00-P0     | Day-1 decisions; open questions filed; ADR-0003 criteria frozen before spike code; spike outcomes recorded; P0 gate review | `P0-GATE-01`, `P0-GATE-02`, `P0-GATE-08`        |
| WS00-P1     | P1 gate review; P2 tasks decomposed and issued                                                                             | `P1-GATE-07`                                    |
| WS00-P2     | P2 gate review; Windows decision from `P2-GATE-04` recorded (scope valve 2 if red); P3 decomposed                          | `P2-GATE-05`                                    |
| WS00-P3     | P3 gate review; ADR-0028 confirmed on track; P4 decomposed                                                                 | `P3-GATE-04`                                    |
| WS00-P4     | P4 gate review; dogfood log opened in STATUS.md; P5 decomposed                                                             | `P4-GATE-05`                                    |
| WS00-P5     | P5 gate review; P6 decomposed                                                                                              | `P5-GATE-05`                                    |
| WS00-P6     | 14-day dogfood logged; v1 exit criteria checked against [roadmap.md](../plan/roadmap.md#v1-exit-criteria); P7 decomposed   | `P6-GATE-06`                                    |
| WS00-P7     | v1.1 exit criteria checked; v2 list refreshed in [open-questions.md](../plan/open-questions.md)                            | `P7-GATE-01`…`P7-GATE-05` evidence in STATUS.md |

## Constraints touched

C-21 and C-28 (docs and examples carry no secrets and no real PII). WS00 does not own [CONSTRAINTS.md](../../CONSTRAINTS.md) content (WS03) but keeps every doc citing C-IDs rather than restating them.

## ADRs

ADR-0000 (template), ADR-0001, ADR-0003 (recording the spike outcome), ADR-0005 (runtime field), ADR-0030, ADR-0031. Every applied scope valve gets a new ADR.

## Done when

v1.1 exit criteria are recorded as met in STATUS.md and every ADR in [docs/adr](../adr/README.md) is Accepted, Rejected or Superseded (none left Proposed).

## Risks

R8 (solo throughput; owner). Reviews R1–R7 at each gate review.
