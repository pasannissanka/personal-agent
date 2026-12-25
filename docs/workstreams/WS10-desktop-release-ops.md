---
id: WS10
title: "Desktop, release & ops"
lead_lens: "Operator"
reviewers: [sandbox-reviewer, boundary-reviewer]
owns:
  - "apps/desktop/**"
  - "apps/host/src/update/**"
  - ".github/**"
  - "docs/ops/**"
  - "tools/gh-bootstrap/**"
  - "package.json"
  - "pnpm-workspace.yaml"
  - "turbo.json"
  - "tsconfig.json"
  - "biome.json"
  - "mise.toml"
  - "rust-toolchain.toml"
  - "Cargo.toml"
  - "deny.toml"
  - "lefthook.yml"
  - "mprocs.yaml"
  - "renovate.json"
depends_on: [WS02, WS03]
phases: [P0, P1, P2, P3, P6, P7]
tasks:
  - id: WS10-P0-01
    title: "Day-1 bootstrap and GitHub setup"
    phase: P0
    depends_on: []
    paths: ["package.json", "pnpm-workspace.yaml", "mise.toml", ".github/**"]
    acceptance:
      - "git init with the council output; mise install; pnpm install; pnpm verify green on the stubs"
      - "Pushed to the public repo; ci-ok green on main"
      - "pnpm gh:bootstrap --rulesets --apply creates labels, milestones from phases.yml and the P0 and P1 issues; ci-ok is the only required check"
      - "Secret scanning, push protection and private vulnerability reporting are on"
    gate: P0-GATE-04
    size: S
    security: true
    labels: ["risk:security"]
  - id: WS10-P0-02
    title: "Procurement day-1 and week-1 items"
    phase: P0
    depends_on: []
    paths: ["docs/ops/procurement.md"]
    acceptance:
      - "Publisher type (individual or company) decided; name and trademark check, domain and DNS, security@ address and privacy-policy URL logged"
      - "Apple Developer Program enrolment started; Windows signing route chosen; Microsoft Store account opened"
      - "GitHub organisation created with hardware-key 2FA in week 1"
    gate: P0-GATE-07
    size: S
    security: false
  - id: WS10-P0-03
    title: "P0-SPK-d notarize a Bun-compiled binary"
    phase: P0
    depends_on: [WS10-P0-02]
    paths: ["spike/**"]
    acceptance:
      - "On branch spike/w1-host-runtime (never merged): codesign --options runtime with the JIT entitlement and notarytool succeed on a Bun-compiled binary"
      - "Gatekeeper accepts the notarized binary on a clean macOS machine; CI run URL recorded"
      - "If the Apple account is not active yet, the blocker and expected date are recorded and R4 is reviewed; a failure here means P2 fails"
    gate: P0-GATE-01
    size: S
    security: true
    labels: ["risk:security"]
  - id: WS10-P0-04
    title: "Nightly six-target matrix"
    phase: P0
    depends_on: [WS10-P0-01]
    paths: [".github/workflows/nightly.yml"]
    acceptance:
      - "nightly.yml builds and tests the stubs on the six targets"
      - "A failure creates or updates one issue labelled nightly-failure"
      - "One green run linked in STATUS.md"
    gate: P0-GATE-06
    size: M
    security: true
    labels: ["risk:security"]
    agent_ready: true
  - id: WS10-P0-05
    title: "Release dry run with provenance"
    phase: P0
    depends_on: [WS10-P0-01]
    paths: [".github/workflows/release.yml"]
    acceptance:
      - "workflow_dispatch dry run produces unsigned artifacts with build provenance attestations"
      - "Signing jobs exist and stay disabled until certificates arrive"
      - "The dry run needs no repository secrets"
    gate: P0-GATE-06
    size: M
    security: true
    labels: ["risk:security"]
    agent_ready: true
  - id: WS10-P0-06
    title: "Renovate, ops runbooks, updater key"
    phase: P0
    depends_on: [WS10-P0-01]
    paths: ["renovate.json", "docs/ops/**"]
    acceptance:
      - "Renovate onboarded, with a rule that keeps the Tauri updater at 2.12.0 or later"
      - "docs/ops runbooks drafted: release, rollback, signing-keys, nightly-triage, slos"
      - "Tauri updater key generated offline; backup locations recorded in docs/ops/signing-keys.md; the key is never in the repo (C-21)"
    gate: P0-GATE-06
    size: S
    security: true
    labels: ["risk:security"]
  - id: WS10-P1-01
    title: "jail CI job"
    phase: P1
    depends_on: [WS03-P1-02]
    paths: [".github/workflows/ci.yml", ".github/workflows/nightly.yml", ".github/actions/**", "tools/repo-guard/src/**", "crates/hn-jail/tests/**", "crates/hn-jail/AGENTS.md", "apps/agentd/src/jail.bun.test.ts", "docs/architecture/**"]
    acceptance:
      - "The jail job runs on PRs touching crates/hn-jail/** or apps/host/src/launcher/** or apps/host/src/egress/**, or labelled ci:full, on Linux, macOS and Windows runners"
      - "jail feeds ci-ok; a skipped jail job counts as success only when no matching path changed"
      - "nightly.yml runs the boundary suite on Linux; macOS and Windows follow with their backends (P2)"
    gate: P1-GATE-02
    size: S
    security: true
    labels: ["risk:security"]
---

# WS10 Desktop, release & ops

**Mission:** install, update, roll back and observe. Every artifact is signed, every update can roll back to N-1, and CI is the single authority (`ci-ok`).

## Owns

`apps/desktop` (Tauri; `src-tauri` joins the Cargo workspace in P2), `apps/host/src/update`, `.github/**` (CODEOWNERS is generated from `.github/sensitive-paths.txt`, owned by WS03), root configs, `docs/ops/`, `tools/gh-bootstrap`, the Docker image.

## Depends on

WS02 (boot sequence, P2), WS03 (jail for the `jail` job and the Windows sandbox).

## Deliverables by phase

| Deliverable | Content                                                                                                                                                                                                                                                                | Acceptance                               |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| WS10-P0     | Day-1 bootstrap; procurement; P0-SPK-d; nightly matrix; release dry run; Renovate, runbooks, updater key                                                                                                                                                               | `P0-GATE-04`, `P0-GATE-06`, `P0-GATE-07` |
| WS10-P1     | `jail` CI job                                                                                                                                                                                                                                                          | `P1-GATE-02`                             |
| WS10-P2     | Tauri tray (every action also a menu item), keychain and socket bridge; OS service (launchd, systemd, Windows Service); signed and notarized installers with the atomic bundle; updater 2.12.0 or later with `requireSignedVersion`; Docker image with a non-root user | `P2-GATE-01`…`P2-GATE-03`                |
| WS10-P3     | EAS builds; Play internal or closed track opened as soon as the Android shell runs; Google OAuth brand verification started                                                                                                                                            | `P3-GATE-03`                             |
| WS10-P6     | Nightly six-target matrix kept green; staged rollout; crash reporting with all text stripped; beacon                                                                                                                                                                   | `P6-GATE-02`, `P6-GATE-03`               |
| WS10-P7     | v1.1 release                                                                                                                                                                                                                                                           | M7 tag with a green live eval run        |

## Constraints touched

C-07 (never ship an OS unsandboxed), C-20, C-21, C-22, C-25.

## ADRs

ADR-0003 (spike d), ADR-0020, ADR-0023, ADR-0024, ADR-0030, ADR-0031.

## Done when

v1.1 is released through the staged updater with signed artifacts on every shipped target, and the rollback runbook has been exercised at least once (`P2-GATE-02`).

## Risks

R4 (owner). Watch list: Tauri updater pin, updater signing key loss, Play 12-tester 14-day closed test.
