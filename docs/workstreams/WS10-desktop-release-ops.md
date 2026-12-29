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
    paths: [".github/workflows/nightly.yml", ".github/actions/**", "docs/ops/nightly-triage.md"]
    acceptance:
      - "nightly.yml builds and tests on the six targets. The five of v1 are green; arm64 Windows may be red, because it is not a v1 target (OQ-09)"
      - "The Linux jobs build engined, so that its tests in the real jail run and are not skipped"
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
    depends_on: [WS10-P0-01, WS10-P2-02]
    paths: [".github/workflows/release.yml", "docs/ops/release.md"]
    acceptance:
      - "workflow_dispatch dry run produces the unsigned node bundle of WS10-P2-02 for the targets that have one, with build provenance attestations"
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
  - id: WS10-P2-01
    title: "Decide how the node is installed, started and replaced"
    phase: P2
    depends_on: [WS02-P2-04]
    paths: ["docs/adr/**", "docs/architecture/13-deployment.md", "docs/ops/**"]
    acceptance:
      - "ADR-0054, Proposed until the maintainer accepts it, answers the four questions below for Linux and Windows. macOS follows the same shape in step B"
      - "Where the files of a version lie, so that the previous version stays beside the new one and a half-copied version is never started"
      - "How hostd starts on Windows as the user's own account (ADR-0046), without a password kept anywhere: a Windows Service with that account needs one. Compares a task at logon, a per-user service and a real service, on a Windows runner or the maintainer's machine"
      - "Who replaces the files and who goes back when hostd ends with `store.rolled_back`. The Tauri updater replaces the app's package only, and hostd has to work without a tray"
      - "What runs when nobody is logged in, on each system"
      - "A change to ADR-0020 or ADR-0024 is a new decision in this ADR, never an edit of the old ones"
    gate: P2-GATE-01
    size: S
    security: false
  - id: WS10-P2-02
    title: "Build the node bundle"
    phase: P2
    depends_on: [WS10-P2-01]
    paths: ["apps/desktop/bundle/**", "apps/desktop/package.json", "apps/desktop/AGENTS.md", "apps/desktop/README.md", "apps/host/package.json", "apps/agentd/package.json", "docs/architecture/13-deployment.md"]
    acceptance:
      - "One command builds hostd, hn, agentd, hn-jail and engined for the machine it runs on, into a folder with one version and a manifest of hashes"
      - "On Linux engined has CP-SAT and its library lies in the bundle, with the licence texts of all that is shipped. On Windows engined is the skeleton, and the manifest says so"
      - "llama-server is not in the bundle yet: the user's own model server is used, as today"
      - "From an empty folder, with no HN_ variable but the data directory, hostd starts and finds its programs. On Linux `hn ask` gets an answer from a stand-in model in the jail"
      - "Unsigned, and marked as a test build. The same commit gives the same list of files"
    gate: P2-GATE-01
    size: M
    security: false
  - id: WS10-P2-03
    title: "Linux: hostd as a systemd user service"
    phase: P2
    depends_on: [WS10-P2-02, WS02-P2-06]
    paths: ["apps/desktop/service/linux/**", "docs/guides/dev-setup.md", "docs/ops/**", ".github/workflows/ci.yml"]
    acceptance:
      - "A systemd user unit with `Delegate=` for cpu, memory and pids starts hostd, and an agent starts in its jail and its cgroup (test on a runner with a user session)"
      - "It starts at login. How to keep it running without a login is described, and is never switched on without asking"
      - "A crash restarts it a limited number of times. A wrong setting does not"
      - "An AppArmor profile lets only our bubblewrap call make user namespaces where Ubuntu blocks them. Without it no agent starts, and `hn status` says why (C-07)"
      - "Stopping the unit leaves no child behind. dev-setup uses the unit instead of the `systemd-run` command, also on WSL"
    gate: P2-GATE-01
    size: M
    security: true
    labels: ["risk:security"]
  - id: WS10-P2-04
    title: "Windows: hostd starts with the user's session"
    phase: P2
    depends_on: [WS10-P2-02, WS02-P2-06]
    paths: ["apps/desktop/service/windows/**", "docs/guides/dev-setup.md", "docs/ops/**", ".github/workflows/ci.yml"]
    acceptance:
      - "hostd starts in the way that ADR-0054 chose, as the user's own account, with no window and no administrator"
      - "The node key comes from the Windows credential store in that way of starting, also after a restart of the machine"
      - "The pipe can be opened by the user's programs and not written to by another account (ADR-0046, test on the Windows runner)"
      - "A crash restarts it a limited number of times. A stop ends it in order"
      - "Until the Windows jail is done, hostd serves its clients but starts no agent, and says so (C-07)"
    gate: P2-GATE-01
    size: M
    security: true
    labels: ["risk:security"]
  - id: WS10-P2-05
    title: "Tauri shell with a tray and a menu"
    phase: P2
    depends_on: []
    paths: ["apps/desktop/**", "Cargo.toml", "deny.toml", ".github/workflows/ci.yml", ".github/actions/**"]
    acceptance:
      - "`src-tauri` joins the Cargo workspace. An icon in the tray has a menu with Open, About and Quit, on Windows and on Linux with GNOME and KDE as far as they show a tray"
      - "Every action is a menu item: on Linux a click on the icon sends no event. Where a desktop has no tray, starting the app again opens the window"
      - "The window shows a local page only: no remote address, a strict content security policy, no shell or file access, and no Tauri command that is not listed (C-15)"
      - "Only one instance runs"
      - "CI builds it on Linux and Windows, and only when something it needs has changed. cargo-deny passes, and each new exception has a reason (C-25)"
    gate: P2-GATE-01
    size: M
    security: true
    labels: ["risk:security"]
  - id: WS10-P2-06
    title: "The app talks to hostd"
    phase: P2
    depends_on: [WS10-P2-05, WS09-P2-01]
    paths: ["apps/desktop/src-tauri/**"]
    acceptance:
      - "A Rust client of the local contract, on the generated types of hn-specs: hello, status, stop, and the lists of open approvals and questions"
      - "It sends nothing but `hello` before hostd has shown the key in `local/key`, and never follows an address from anywhere else (ADR-0046, test with a false hostd)"
      - "It works against the real hostd on Linux and Windows in CI"
      - "hostd not running, starting, too old, too new or with another key are five different states, and none of them blocks the app"
      - "The page in the window cannot reach this client yet. The bridge for the UI comes with step A4"
    gate: P2-GATE-01
    size: M
    security: true
    labels: ["risk:security"]
  - id: WS10-P2-07
    title: "The tray controls hostd"
    phase: P2
    depends_on: [WS10-P2-06, WS10-P2-03]
    paths: ["apps/desktop/src-tauri/**", "docs/guides/dev-setup.md"]
    acceptance:
      - "The menu shows whether hostd runs, its version, whether agents can start, what is left of the budget, and how many approvals and questions wait"
      - "Start, Stop and Start with my session work on Linux. On Windows they work once WS10-P2-04 is merged, and are greyed out with a reason until then"
      - "Quitting the tray leaves hostd running, and a run that goes on finishes (test, the exit of step A3)"
      - "Stop asks first when a run is going on"
      - "The tray approves nothing: it names the command, and in step A4 the screen, where the user sees the whole call (C-13)"
    gate: P2-GATE-01
    size: M
    security: true
    labels: ["risk:security"]
  - id: WS10-P2-08
    title: "Installers for Linux and Windows, unsigned"
    phase: P2
    depends_on: [WS10-P2-07, WS10-P2-04]
    paths: ["apps/desktop/**", ".github/workflows/release.yml", "docs/ops/**"]
    acceptance:
      - "A .deb and a Windows installer for the current user put the app and the node bundle in place as ADR-0054 says, and hostd runs afterwards"
      - "Removing the app stops hostd and removes the programs and the service. It keeps the data directory and says where it is"
      - "Installing over an older version keeps the data and the previous version"
      - "Install, first start, `hn status` and removal pass on clean Linux and Windows runners"
      - "The file name and the first window say that this is an unsigned test build. Nothing is published"
    gate: P2-GATE-01
    size: M
    security: true
    labels: ["risk:security"]
  - id: WS10-P2-09
    title: "Updater that takes only signed, newer versions"
    phase: P2
    depends_on: [WS10-P2-08]
    paths: ["apps/desktop/**", "CONSTRAINTS.md", "docs/ops/**", ".github/workflows/ci.yml"]
    acceptance:
      - "tauri-plugin-updater is 2.12.0 or later with `requireSignedVersion` on. A check in CI fails when either changes, when downgrades are allowed or when an address is not https, and C-22 names it (P2-GATE-03)"
      - "Tests with a throwaway key made in the test refuse: a wrong signature, no signature, an older version, and an old signed file that is announced as new"
      - "The page in the window can neither start an update nor change its settings"
      - "The updater is off in every build until the maintainer has made the real key offline (WS10-P0-06). No session makes or sees that key (C-21)"
      - "The user is asked before an update is installed. A run that is going on is not cut off"
    gate: P2-GATE-03
    size: M
    security: true
    labels: ["risk:security"]
  - id: WS10-P2-10
    title: "Go back to the previous version"
    phase: P2
    depends_on: [WS10-P2-09, WS02-P2-04]
    paths: ["apps/host/src/update/**", "apps/host/src/main.ts", "apps/desktop/src-tauri/**", "apps/desktop/service/**", "docs/ops/rollback.md", "docs/architecture/13-deployment.md", ".github/workflows/nightly.yml"]
    acceptance:
      - "When the new version cannot start or fails its self-test, the previous one starts again with the restored database, with nobody at the machine (ADR-0048, ADR-0054)"
      - "It goes back once and not in a loop. The user sees which version failed and its error code"
      - "A power cut at any step leaves one version that starts; a test stops the process at each step"
      - "The previous version is removed only after the new one is marked good"
      - "A forced rollback from N to N-1 passes nightly on Linux and Windows (P2-GATE-02)"
    gate: P2-GATE-02
    size: M
    security: true
    labels: ["risk:security"]
  - id: WS10-P2-11
    title: "Docker image with a non-root user"
    phase: P2
    depends_on: [WS10-P2-02, WS02-P2-06]
    paths: ["apps/desktop/docker/**", ".github/workflows/nightly.yml", "docs/ops/**", "docs/architecture/13-deployment.md"]
    acceptance:
      - "The image runs hostd as the user `homenode`, for x64 and arm64, with the data directory in a volume and `hn` inside the container (ADR-0046)"
      - "The card finds the fewest rights with which an agent starts in its jail inside the container, and writes them down with what each one opens. `--privileged` and the Docker socket are never among them"
      - "Without those rights hostd runs, starts no agent and says why (C-07)"
      - "The node key does not lie in the image or its layers (C-21). The base image is pinned by digest (C-25)"
      - "Built and started nightly, and pushed nowhere"
    gate: P2-GATE-01
    size: M
    security: true
    labels: ["risk:security"]
  - id: WS10-P3-01
    title: "Bridge: the page talks to hostd through the app"
    phase: P3
    depends_on: [WS08-P3-01]
    paths: ["apps/desktop/src-tauri/**", "apps/client/**", ".github/workflows/ci.yml", "docs/architecture/01-trust-zones-and-processes.md", "docs/architecture/09-generated-ui.md", "docs/security/threat-model.md"]
    acceptance:
      - "The app gives the page one command for requests of the local contract and one channel for events of its runs. It is the only capability, for the main window only. The page still opens no socket (ADR-0046)"
      - "Only requests on a list pass, and a new one needs a change of that list. At first: status, ask, cancel, and the lists and answers of approvals, questions and conversations. Never `hello`, `stop` or a change of an object. Tests try each"
      - "The key of the endpoint, the name of the socket or pipe and the paths of the user never reach the page (C-21)"
      - "What the page sends and what hostd answers is checked against the generated types. Sizes, open requests and open runs have limits. Logs hold codes only (C-26)"
      - "The bridge has its own connection, so a long run does not hold up the tray. When hostd ends or starts again, the page hears it and goes on"
      - "After an update the app is newer than the hostd that still runs. Then the tray works as before, and the page says that the node has to start again"
      - "The CI job `desktop` sends a request from the page to the real hostd and gets the answer, on Linux and Windows"
    gate: P3-GATE-02
    size: M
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
