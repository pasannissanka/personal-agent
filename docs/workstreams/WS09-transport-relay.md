---
id: WS09
title: "Transport & relay"
lead_lens: "Warden"
reviewers: [sandbox-reviewer, spec-steward, test-author]
owns:
  - "packages/protocol/**"
  - "apps/relay/**"
  - "apps/host/src/transport/**"
depends_on: [WS01]
phases: [P1, P2, P3, P6]
tasks:
  - id: WS09-P1-01
    title: "Noise IK test vectors"
    phase: P1
    depends_on: [WS01-P0-05]
    paths: ["packages/protocol/**", "specs/fixtures/protocol/**"]
    acceptance:
      - "Noise IK handshake and transport test vectors committed and passing in @hn/protocol (ADR-0011)"
      - "The relay envelope schema carries ciphertext and routing fields only (C-23)"
      - "Vectors are stored as data so the client and any Rust side can replay them later"
    gate: P3-GATE-01
    size: M
    security: true
    labels: ["risk:security"]
  - id: WS09-P2-01
    title: "hostd serves local clients"
    phase: P2
    depends_on: [WS01-P2-01]
    paths: ["apps/host/src/transport/**", "apps/host/src/cli/**", "packages/testkit/**", ".dependency-cruiser.cjs", "biome.json", "CONSTRAINTS.md", "docs/security/threat-model.md"]
    acceptance:
      - "A running hostd accepts local clients as the ADR says and refuses another OS user; tested on Linux, and on Windows where the test can run"
      - "The boundary suite shows that a jailed agentd and a jailed stdio MCP server cannot reach the endpoint, with an unjailed control that can (C-09)"
      - "Every message passes the generated validator; an invalid, oversized or unknown one closes that connection only"
      - "A client that disconnects or stops reading does not stop a run or grow hostd's memory without limit"
      - "Logs hold ids and codes, never questions or answers (C-26)"
    gate: P2-GATE-01
    size: M
    security: true
    labels: ["risk:security"]
---

# WS09 Transport & relay

**Mission:** a blind, end-to-end encrypted path from the node to its devices. The relay routes ciphertext and never holds keys or plaintext.

## Owns

`@hn/protocol`, `apps/relay` (Worker), and the host `transport/` module.

## Depends on

WS01. Lane D (Noise vectors) runs from P1.

## Deliverables by phase

| Deliverable | Content                                                                                                                                               | Acceptance                            |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| WS09-P1     | Noise IK vectors                                                                                                                                      | Advances `P3-GATE-01`                 |
| WS09-P2     | hostd serves local clients (CLI, tray, desktop UI); update-rollout endpoint in the relay Worker: cohorts 1%, 10%, 50%, 100%; freeze above 2% failures | `P2-GATE-02` rollout path exercised   |
| WS09-P3     | Noise IK relay, push, QR pairing; relay availability target set in `docs/ops/slos.md`                                                                 | `P3-GATE-01`                          |
| WS09-P6     | Relay hardening                                                                                                                                       | `P6-GATE-03` rollout without a freeze |

## Constraints touched

C-21, C-22 (signed bundles and updates), C-23.

## ADRs

ADR-0011, ADR-0012, ADR-0024.

## Done when

The relay passes the blindness tests (envelope-only imports, C-23), pairing and sync work on Android, and the staged rollout reaches 100%.

## Risks

No register entry owned. Feeds R4 through the update rollout path.
