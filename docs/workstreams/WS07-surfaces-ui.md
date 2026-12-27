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
  - id: WS07-P2-01
    title: "spec-runtime: read values out of a query result"
    phase: P2
    depends_on: [WS07-P1-01]
    paths: ["packages/spec-runtime/**"]
    acceptance:
      - "A pointer finds its value in a query result, and inside a List `item` in its row. It reads own properties only: `/__proto__` finds nothing (property test)"
      - "A value carries the data class of the query result, never one from the pointer or the surface (C-04)"
      - "A value that is not there gives `missing`, no rows give `empty`, and old data gives `stale` with its time. Nothing throws"
      - "Formatters for date, time, duration, number and money, with the locale and time zone passed in. The same input gives the same text on hostd and in a client"
      - "Pure and deterministic, with no node:, bun: or React import (C-24)"
    gate: P3-GATE-02
    size: S
    security: false
  - id: WS07-P3-01
    title: "spec-runtime: check a surface and make it ready to draw"
    phase: P3
    depends_on: [WS01-P3-01, WS07-P2-01]
    paths: ["packages/spec-runtime/**", "docs/architecture/09-generated-ui.md"]
    acceptance:
      - "`lintSurface` adds what a schema cannot say: an unknown query, command or formatter, and a pointer that the query's fields do not have. Each finding has a hint how to repair it"
      - "`resolveSurface` turns a valid surface and its query results into a tree of components with plain values and states. Limits on rows and size hold"
      - "A component that the client does not know becomes its fallback. An Agenda that becomes a List gets an `item` made for it"
      - "A surface that fails the check is not resolved: the caller gets the findings, not half a screen"
    gate: P3-GATE-02
    size: M
    security: false
  - id: WS07-P3-02
    title: "The 10 components in React Native"
    phase: P3
    depends_on: [WS07-P1-01]
    paths: ["packages/ui-catalog/**", "packages/tokens/**", "package.json", "pnpm-workspace.yaml", "docs/adr/0027-test-runners.md"]
    acceptance:
      - "Stack, Section, Card, List, Text, Badge, Stat, Progress, Agenda and Button draw every state of their catalog entry in light and dark, on the web through react-native-web"
      - "Colours, sizes and distances come only from @hn/tokens. Text over every surface is AA (P3-GATE-02)"
      - "Each has a role and a name for screen readers, and Button works from the keyboard"
      - "React, React Native and react-native-web come in here at the versions of the current Expo SDK, pinned in the pnpm catalog. The host and shared packages do not get them (C-24)"
      - "Vitest runs the tests, as the maintainer decided (OQ-16). ADR-0027, still Proposed, says the same afterwards"
    gate: P3-GATE-02
    size: M
    security: false
  - id: WS07-P3-03
    title: "spec-renderer: draw a fixture surface"
    phase: P3
    depends_on: [WS07-P3-01, WS07-P3-02]
    paths: ["packages/spec-renderer/**"]
    acceptance:
      - "The fixture surfaces of WS01-P3-01 are drawn on the web in light and dark, and compared with golden snapshots that one command regenerates"
      - "Data is drawn as plain text: HTML, a link or a script in a record stays text (C-15, C-29)"
      - "A Button gives the id of its command and its arguments to the caller. The renderer runs nothing, and a label never stands for the action or its risk (C-13)"
      - "A component that fails is replaced by a short notice, and the rest of the surface stays"
      - "A screenshot from a real browser in the PR"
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
