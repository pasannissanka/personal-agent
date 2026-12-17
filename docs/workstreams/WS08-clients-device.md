---

id: WS08
title: "Clients & device"
lead_lens: "Craftsman"
reviewers: [boundary-reviewer, sandbox-reviewer, test-author]
owns:

- "apps/client/**"
- "packages/client-store/**"
- "packages/capabilities/**"
  depends_on: [WS07, WS09]
  phases: [P3, P4, P5, P6]
  tasks: []

---

# WS08 Clients & device

**Mission:** Android first, then iOS and web: render signed bundles offline, queue writes in an outbox, approve calls, and expose device capabilities behind rules gates.

## Owns

`apps/client`, `@hn/client-store`, `@hn/capabilities`. No P0 or P1 tasks: the client stubs stay plain TS until P3 (Expo arrives with WS07-P3).

## Depends on

WS07 (renderer, catalog), WS09 (relay, pairing), WS02 (bundle builder, P3).

## Deliverables by phase

| Deliverable | Content                                                                                                  | Acceptance                              |
| ----------- | -------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| WS08-P3     | Android shell (fixed tabs, 5 max; route `/p/[pack]/[surface]`), outbox, QR pairing; web read and approve | `P3-GATE-01`                            |
| WS08-P4     | Approval inbox                                                                                           | M4 demo: approval card on the phone     |
| WS08-P5     | Android notification listener capability behind a rules gate (plan change T17)                           | M5 demo: work to-dos from notifications |
| WS08-P6     | iOS app, app-review notes, beta (scope valve 1 makes iOS v1.0.x)                                         | `P6-GATE-04` on Android                 |

## Constraints touched

C-04 (device data stays within its data class), C-13 (approvals), C-15 (no webview code execution), C-23, C-24.

## ADRs

ADR-0010, ADR-0011, ADR-0012, ADR-0027.

## Done when

Both reference packs run end to end on Android (`P6-GATE-04`) and the dogfood brief is on the phone by 06:00 on 14 of 14 days (`P6-GATE-06`).

## Risks

R5 (owner). Watch list: Expo with the pnpm isolated linker. Open question: Play notification-listener declaration.
