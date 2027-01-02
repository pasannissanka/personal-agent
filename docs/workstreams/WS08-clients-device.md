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
tasks:
  - id: WS08-P3-01
    title: "The Expo app in the window of the desktop app"
    phase: P3
    depends_on: [WS07-P3-03, WS10-P2-08]
    paths: ["apps/client/**", "apps/desktop/**", "package.json", "pnpm-workspace.yaml", "turbo.json", ".gitignore", ".github/workflows/ci.yml", ".github/workflows/release.yml", "docs/architecture/09-generated-ui.md", "docs/guides/dev-setup.md"]
    acceptance:
      - "`apps/client` is an Expo app of the SDK whose React versions the catalog already has. Its web export replaces the page of the desktop app. No phone build"
      - "Four places: Today, Ask, Approvals and Settings, each still empty, in light and dark, with colours and sizes from @hn/tokens. All of it works from the keyboard and has roles and names for a screen reader"
      - "The page loads files of the app only. The rules of the window allow its own script file and, for the style sheet of react-native-web, one empty style element by its hash. No inline script, no `unsafe-inline`, no `unsafe-eval` and no address outside (C-15). The tests in `tests/config.rs` say so instead of that there is no script"
      - "It looks right in WebKitGTK and in WebView2, not only in Chromium: the CI job `desktop` finds a laid-out page on Linux and Windows"
      - "Expo sends no telemetry in the build or in the app (C-20), and no package runs an install script (C-25)"
      - "The installers contain the export and the licence text of every package in it. A package without a text stops the build"
      - "The page can still ask the app for nothing. Screenshots in the PR"
    gate: P3-GATE-02
    size: M
    security: true
    labels: ["risk:security"]
  - id: WS08-P3-02
    title: "Ask: a question, its progress and its answer"
    phase: P3
    depends_on: [WS10-P3-01]
    paths: ["apps/client/**", "packages/testkit/**", "docs/guides/dev-setup.md"]
    acceptance:
      - "The user asks a question and sees which agent works and what it does, how long it has taken, and then the answer. They can stop the run. A local model can take minutes, so the screen never looks stuck"
      - "The next question goes on with the conversation. A button starts a new one"
      - "A question of an agent (`ask_user`) is answered here, by a choice or by text. The screen says which agent asks, and that an answer is no approval (C-13)"
      - "When a run waits for an approval, the screen says so and leads to it"
      - "Closing the window loses nothing: when it is open again, the screen reads the conversation from hostd and finds the run or its answer"
      - "Answers are plain text: HTML, a link or Markdown stays text (C-15, C-29). What the user types or pastes into the field counts as typed, as in a terminal. Nothing else can fill or send the field (C-19)"
      - "Each state has plain words and a next step: hostd is not running, no model is set up, agents cannot start, the budget is spent, the run failed"
    gate: P3-GATE-02
    size: M
    security: false
  - id: WS08-P3-03
    title: "Approvals: what, why, and yes or no"
    phase: P3
    depends_on: [WS08-P3-02]
    paths: ["apps/client/**", "packages/spec-runtime/**", "apps/host/src/cli/**", "apps/desktop/src-tauri/tests/page.rs", "apps/desktop/src-tauri/tests/config.rs", "apps/host/src/harness/permissions/rules.test.ts"]
    acceptance:
      - "The list shows what waits, from hostd and never from a surface: the agent, the tool, the risk and the reason. The number that waits stands beside the name of the screen"
      - "A Proposal is shown change by change in plain words: what it was, what it becomes and why. The words of the model are marked as such. `hn approvals` and the screen use the same code, which moves from the host to `@hn/spec-runtime`"
      - "Any other call is shown with all of its arguments. Nothing is cut without saying so, and invisible characters and characters that change the direction of text are made visible (C-13)"
      - "Each approval has its own yes and no. There is no yes to all, no key decides without the button in focus, and a list that changes never moves another approval under the pointer"
      - "When a record has changed, or the approval is used or closed, the screen says that nothing was done. An approval of a high risk looks different from others, not only by its colour"
      - "After a yes the run goes on, and its answer is in Ask"
    gate: P3-GATE-02
    size: M
    security: true
    labels: ["risk:security"]
  - id: WS08-P3-04
    title: "Today"
    phase: P3
    depends_on: [WS05-P3-01, WS08-P3-03]
    paths: ["apps/client/**", "apps/desktop/src-tauri/src/hostd/bridge.rs", "apps/desktop/src-tauri/tests/**", "apps/desktop/README.md", "docs/security/threat-model.md", "docs/architecture/09-generated-ui.md", ".github/workflows/ci.yml"]
    acceptance:
      - "The screen draws the Today surface that hostd serves, through `resolveSurface` and `SurfaceView`. It has no layout of its own for the plan"
      - "It asks again after an approval, at the end of a run, when the window comes to the front and at midnight. While hostd is away it keeps what it had and says from when that is"
      - "With nothing planned it says how to begin: tell Ask about the shifts, then ask for a plan"
      - "The text of a record is plain text (C-29). A surface that fails its check shows a notice and not half a screen"
      - "The screen writes nothing: records change only through a Proposal and its approval"
    gate: P3-GATE-02
    size: S
    security: true
    labels: ["risk:security"]
  - id: WS08-P3-05
    title: "Settings: the state of the node, and memory"
    phase: P3
    depends_on: [WS10-P3-01]
    paths: ["apps/client/**", "apps/desktop/src-tauri/**", "apps/desktop/README.md", "docs/security/threat-model.md", "Cargo.lock"]
    acceptance:
      - "It shows the version, whether agents can start, the model of each tier and its provider, and what is spent and left of the 8 hours and of the week, with the time of the reset (ADR-0047)"
      - "It lists the notes and the candidates with their agent and data class. The user promotes or discards one at a time, and sees the whole text before (C-19)"
      - "It lists the agents, with what each may use and see, and the permission rules. Both are read-only here and name the command of `hn` that changes them"
      - "Where something is missing, it names the next step"
    gate: P3-GATE-02
    size: M
    security: true
    labels: ["risk:security"]
  - id: WS08-P3-06
    title: "Conversations: find, read and delete"
    phase: P3
    depends_on: [WS08-P3-02, WS01-P3-02]
    paths: ["apps/client/**", "apps/desktop/src-tauri/**", "apps/host/src/harness/**", "apps/host/src/cli/**", "docs/security/threat-model.md", "apps/desktop/README.md", "docs/architecture/03-context-and-memory.md"]
    acceptance:
      - "The user finds an earlier conversation, reads it and goes on with it"
      - "Deleting asks first and says what it does: the conversation is never shown or sent to a model again, but its text stays in the event log of this node, and saved notes stay"
      - "When hostd leaves an earlier answer out because the model may not see it, Ask and `hn ask` tell the user. The model does not hear of it (C-04, test)"
    gate: P3-GATE-02
    size: S
    security: true
    labels: ["risk:security"]
  - id: WS08-P3-07
    title: "Settings: change the model, the key and the budgets"
    phase: P3
    depends_on: [WS08-P3-05, WS02-P3-02]
    paths: ["apps/client/**", "apps/desktop/src-tauri/**", "docs/guides/dev-setup.md", "docs/security/threat-model.md", "apps/desktop/README.md", "apps/desktop/AGENTS.md"]
    acceptance:
      - "A user who has only installed the app can set up a local model server or a cloud provider without a terminal"
      - "The key is entered in the way that ADR-0055 decides. It is never shown again, and never in a log, an error, the store of the page or a screenshot of a test (C-21)"
      - "Before anything is saved the user sees which data may go to which provider, and what it may cost. Without a budget paid calls stay off (C-04, ADR-0047)"
      - "One small call checks the setup. A failure is explained in plain words, and the setup before stays in force"
    gate: P3-GATE-02
    size: M
    security: true
    labels: ["risk:security"]
---

# WS08 Clients & device

**Mission:** Android first, then iOS and web: render signed bundles offline, queue writes in an outbox, approve calls, and expose device capabilities behind rules gates.

## Owns

`apps/client`, `@hn/client-store`, `@hn/capabilities`. The desktop UI comes first (step A4): the web export of the same Expo app inside Tauri. The phones follow in step C.

## Depends on

WS07 (renderer, catalog), WS09 (relay, pairing), WS02 (bundle builder, P3).

## Deliverables by phase

| Deliverable | Content                                                                                                                                                         | Acceptance                              |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| WS08-P3     | Desktop UI: Today, Ask, Approvals, Settings (step A4). Android shell (fixed tabs, 5 max; route `/p/[pack]/[surface]`), outbox, QR pairing; web read and approve | `P3-GATE-01`                            |
| WS08-P4     | Approval inbox                                                                                                                                                  | M4 demo: approval card on the phone     |
| WS08-P5     | Android notification listener capability behind a rules gate (plan change T17)                                                                                  | M5 demo: work to-dos from notifications |
| WS08-P6     | iOS app, app-review notes, beta, [onboarding](../plan/accelerated-plan.md#onboarding-in-step-e) (scope valve 1 makes iOS v1.0.x)                                | `P6-GATE-04` on Android                 |

## Constraints touched

C-04 (device data stays within its data class), C-13 (approvals), C-15 (no webview code execution), C-23, C-24.

## ADRs

ADR-0010, ADR-0011, ADR-0012, ADR-0027.

## Done when

Both reference packs run end to end on Android (`P6-GATE-04`) and the dogfood brief is on the phone by 06:00 on 14 of 14 days (`P6-GATE-06`).

## Risks

R5 (owner). Watch list: Expo with the pnpm isolated linker. Open question: Play notification-listener declaration.
