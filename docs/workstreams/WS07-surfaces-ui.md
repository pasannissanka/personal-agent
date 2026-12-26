---
id: WS07
title: "Surfaces & UI"
lead_lens: "Craftsman"
reviewers: [spec-steward, test-author]
owns:
  - "packages/spec-runtime/**"
  - "packages/spec-renderer/**"
  - "packages/ui-catalog/**"
  - "packages/tokens/**"
  - "packages/widgets/**"
  - "evals/suites/surfaces/**"
depends_on: [WS01]
phases: [P1, P2, P3, P4, P5, P6, P7]
tasks:
  - id: WS07-P1-01
    title: "Tokens and first 10 catalog entries"
    phase: P1
    depends_on: [WS01-P0-05]
    paths: ["packages/tokens/**", "packages/ui-catalog/**", "packages/spec-schema/**", "specs/**", "crates/hn-specs/**", "docs/architecture/**"]
    acceptance:
      - "Design tokens for colour, type and spacing in light and dark themes; an AA contrast check over every text/background pair passes"
      - "10 catalog component specs (props schema, states) in `spec-schema` (ADR-0010) validate against fixtures; plain TS, no Expo dependencies until P3"
      - "Catalog entries are data only, with no executable fields (C-15)"
    gate: P3-GATE-02
    size: M
    security: false
---

# WS07 Surfaces & UI

**Mission:** generated UI is signed data, not code: a fixed component catalog, a spec runtime and a renderer that degrade safely.

## Owns

`@hn/spec-runtime`, `@hn/spec-renderer`, `@hn/ui-catalog`, `@hn/tokens`, `@hn/widgets`, and the surfaces eval suite.

## Depends on

WS01 (`surface/1` from P3). Lane C runs against fixtures from P1.

## Deliverables by phase

| Deliverable | Content                                                                                                                                                                                            | Acceptance                                                        |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| WS07-P1     | Tokens and the first 10 catalog entries                                                                                                                                                            | Advances `P3-GATE-02`                                             |
| WS07-P2     | 15 more catalog components                                                                                                                                                                         | Fixture validation and contrast check green                       |
| WS07-P3     | `homenode.core@1` catalog (about 40 components); `spec-runtime` (lint, compile-down, resolver, functions, overlays); `spec-renderer` with fallbacks; Expo dependencies arrive (ADR-0027 jest-expo) | `P3-GATE-01`, `P3-GATE-02`                                        |
| WS07-P4     | Approval and capability-diff cards                                                                                                                                                                 | Approval card renders the call hash's arguments exactly (C-13)    |
| WS07-P5     | Connector install card                                                                                                                                                                             | Card fields come from the manifest, never from server text (C-29) |
| WS07-P6     | Five widget templates (`w.stat`, `w.progress`, `w.agenda3`, `w.list5`, `w.action`); scope valve 3 keeps `w.agenda3` and `w.stat`                                                                   | Widget snapshots green                                            |
| WS07-P7     | Skill card                                                                                                                                                                                         | `P7-GATE-05` injection suite                                      |

## Constraints touched

C-13 (approval cards), C-15, C-24, C-29.

## ADRs

ADR-0010, ADR-0027.

## Done when

The full catalog renders every fixture surface with fallbacks, AA contrast and renderer snapshots are green, and widgets ship within the scope valves.

## Open items

- `lowersTo`, formatters, command arguments and the check that every id in `children` and `item` exists come with `surface/1` in P3. An `Agenda` that becomes a `List` needs an `item` made for it.
- The P3 resolver takes the data class of a value from the query result, never from the pointer (C-04), and reads own properties only, so that `/__proto__` finds nothing.
- A button's `label` can say something else than its `command` does: the approval card shows the action and risk of the registry, never the label (C-13).

## Risks

No register entry owned. Feeds R8 through P6 load (widgets).
