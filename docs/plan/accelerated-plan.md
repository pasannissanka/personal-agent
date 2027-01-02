# Accelerated implementation plan

Status: plan of record since 2026-12-26 · Owner: WS00 · Scope is unchanged: [roadmap.md](roadmap.md) · Gates: [phases.yml](phases.yml) · Live status: [STATUS.md](STATUS.md)

This is the order of work after P1. Scope, constraints and gates have not changed. [implementation-steps.md](implementation-steps.md) is the original order and stays as a reference for what each phase holds.

## Why the order changes

- A Mac is expected between 18 and 31 January 2027. The macOS jail, launchd service, signing and iOS wait for it. Android could start without it, but waits too (maintainer, 2026-12-26).
- hostd, the agent harness, the tray and the desktop UI need no Mac. The desktop UI is the Expo web export inside Tauri, so it also builds much of the phone app.
- The P1 task cards took about four days, not six weeks. The dates below assume that pace. They are targets, not estimates: later work has more UI and OS work in it, and human review is the bottleneck.

The working rules of the old plan hold: one task is one PR, at most 3 open agent PRs, `security: true` PRs merge one at a time, and never-cut items stay.

## Steps

| Step | Dates               | Goal                                            | From the old plan                                  | Exit                                                                                                                         |
| ---- | ------------------- | ----------------------------------------------- | -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| A1   | 27 Dec to 2 Jan     | hostd that can be used every day                | P1 gate, part of P2                                | A question, an approval and a saved note go through one running hostd; a bad start rolls back                                |
| A2   | 3 to 9 Jan          | Agent harness                                   | P4 without the pack-architect; P2 solver           | On Linux, a subagent proposes a plan, `solve` places it and the user approves it in the CLI                                  |
| A3   | 10 to 16 Jan        | Tray, services, UI foundation                   | P2 without macOS; first half of P3 UI              | Installs on Windows and Linux; quitting the tray leaves hostd running; a fixture surface renders                             |
| A4   | 17 to 23 Jan        | Desktop UI                                      | P3 without phones and relay                        | "Plan my days around my shifts" is asked, approved and shown in Today, all in the desktop app                                |
| A5   | 2 Jan until the Mac | Connectors and packs                            | P5 without the reader, Gmail and Drive; part of P4 | On Windows and Linux, a plan keeps the appointments of a real calendar free, and a connector whose tools change is suspended |
| B    | Mac + 1 week        | macOS                                           | macOS part of P2                                   | `P2-GATE-01` to `P2-GATE-03`, and the macOS boundary suite                                                                   |
| C    | after B             | Relay, Android, then iOS                        | rest of P3; iOS from P6                            | `P3-GATE-01` to `P3-GATE-03`                                                                                                 |
| D    | beside C            | The other connectors                            | rest of P5                                         | `P5-GATE-01` to `P5-GATE-04`                                                                                                 |
| E    | after C and D       | Pack-architect if still open, onboarding, to v1 | rest of P4; P6                                     | `P4-GATE-01` to `P4-GATE-04`, `P6-GATE-01` to `P6-GATE-08`                                                                   |

A phase gate closes only when all of its checks pass, whatever step the work was done in. P2 therefore stays open until step B.

## A1: hostd that can be used every day

Today each `hn` command opens the node itself, so nothing can talk to a running hostd. The tray and the UI both depend on changing that, so it comes first.

The cards are in the front matter of the workstream that each ID names. Their status is in [STATUS.md](STATUS.md#step-a1-done-2026-12-26-hostd-that-can-be-used-every-day).

### Lanes for three sessions

One session per lane. A session takes the next card of its lane when its last PR is merged.

| Lane            | 1st          | 2nd          | 3rd          | 4th          |
| --------------- | ------------ | ------------ | ------------ | ------------ |
| 1, local client | `WS01-P2-01` | `WS09-P2-01` | `WS02-P2-01` | `WS02-P2-02` |
| 2, host         | `WS03-P2-01` | `WS02-P2-04` | `WS02-P2-03` |              |
| 3, no security  | `WS05-P2-01` | `WS00-P1-01` | `WS05-P1-01` | `WS07-P1-01` |

**Can start now, in parallel:** `WS01-P2-01`, `WS03-P2-01` and `WS05-P2-01`. They share no source files. `WS05-P2-01` changes the prompts in `packs/core/agents/**`, so its PR needs a Security review block although the card is not a security card.

**Must be in sequence:** all of lane 1. `WS02-P2-03` needs `WS02-P2-01` and `WS03-P2-01`.

`WS01-P2-02`, the solver contract, was added to lane 3 on 2026-12-26 and comes before `WS05-P1-01`, which uses its types.

`WS05-P1-01` names the deferred P0 gate review as a dependency. It may start without it, like the other P1 cards ([STATUS.md](STATUS.md#p1-tasks)).

Rules for the sessions:

1. At most 3 agent PRs are open, and `security: true` PRs merge one at a time. A session does not start a security card while a security PR is open. It then takes the next unblocked card of lane 3.
2. Start from an up-to-date `main`. When another lane's PR merges first, merge `main` into the branch. Never rebase a pushed branch and never force-push.
3. Every PR edits `STATUS.md`. On a conflict in the log or a table, keep both sides.
4. ADR numbers are reserved, so that lanes do not collide: 0046 for `WS01-P2-01`, 0047 for `WS03-P2-01`, 0048 for `WS02-P2-04`. An unused number is given back in the PR. Only the maintainer sets an ADR to Accepted.
5. The next free store migration is version 9 and goes to `WS03-P2-01`. Another card that needs one takes the number after the highest on `main` when it merges.
6. Lane 1 and lane 2 both touch `apps/host/src/cli/**` and `main.ts`. Lane 1 has the right of way there; keep lane 2's changes in new files where possible.
7. When a card is wrong or too large, stop and tell the maintainer. Never widen its `paths` silently.
8. After the last card of A1, one session writes the cards of A2 for review.

### Findings that the cards build on

- **`hn ask` ran for real** on 2026-12-25, on WSL with a local model server and the real jail, and `hn replay` gave the same hash twice.
- **The prompt misleads small models.** With 3B and 8B models, "gym is at 15:30 on weekdays" made the main agent call `run_subagent` and give up. One answer repeated the "night shifts" example of the prompt as the user's own words, and one talked about the untrusted fence (`WS05-P2-01`).
- **Only `memory` and `run_subagent` exist.** No old phase named `query`, `get_entity`, `search`, `propose`, `ask_user` or the three catalog tools. They now belong to WS02-P4.
- **Approvals and memory only lack a way in.** `Approvals.pending` and `decide`, `Sessions.waiting` and `resume`, and `Memory.list`, `promote` and `discard` are there (`WS02-P2-02`).
- **The budget is per run.** Nothing adds up a day, and `hostd` starts with no provider and no provider key (`WS03-P2-01`).
- **The local model name is sent as it is,** with its `local:` prefix. A server that picks models by name needs one of that name (`WS02-P2-03`).
- **What Linux needs:** kernel 6.7 or later for Landlock ABI 4, bubblewrap, and a cgroup v2 of hostd's own. On WSL that is WSL 3.0.5 or later, and `systemd-run --user --scope -p Delegate=yes` gives the cgroup (`WS02-P2-01`).
- **Tests that fail on a Windows machine, not in CI:** two in `tools/repo-guard` need file names that Windows refuses. The `C-07 the shipped hostd takes no settings` test in `apps/host/src/cli/demo.bun.test.ts` sets only `HOME`, so on Windows hostd opens the real `~/.homenode` of the user. No card has them yet.
- **Cloud containers may have another Bun version.** Install the one in `mise.toml` before running tests. The tests in the real jail are skipped without it and run in CI's `jail` job.

## A2: agent harness

The cards are in the front matter of the workstream that each ID names. Their status is in [STATUS.md](STATUS.md#step-a2-done-2026-12-27-agent-harness). The maintainer reviewed and merged them on 2026-12-26.

What each point of the plan became:

| Point                                                        | Cards                                    |
| ------------------------------------------------------------ | ---------------------------------------- |
| Shape of an agent, `core.TurnResult` (OQ-12), typed Proposal | `WS01-P4-01`, `WS01-P4-02`               |
| Read tools `query` and `get_entity`                          | `WS02-P4-02`                             |
| `propose` and `ask_user`                                     | `WS02-P4-03`, `WS02-P4-04`               |
| Context layers with a clearance filter, then compaction      | `WS04-P4-01`, `WS04-P4-02`               |
| Subagents from the registry, and taint across them           | `WS04-P4-03`, `WS03-P4-01`, `WS02-P4-06` |
| CP-SAT and `solve`                                           | `WS05-P2-02`, `WS02-P4-05`               |
| Windows jail trial (OQ-08, scope valve 2)                    | `WS03-P2-02`                             |
| Left open by A1: rules that ask first, remaining budget      | `WS01-P4-03`, `WS02-P4-01`, `WS02-P2-05` |
| Left open by A1: tests that fail on a Windows machine        | `WS11-P2-01`                             |
| The exit of the step: prompts and the test of the whole path | `WS05-P4-01`                             |

ADR-0028 (CEL) is not needed yet: no pack rules run in this step.

### Lanes for A2

| Lane                    | 1st          | 2nd          | 3rd          | 4th          | 5th          | 6th          |
| ----------------------- | ------------ | ------------ | ------------ | ------------ | ------------ | ------------ |
| 1, tools                | `WS01-P4-01` | `WS01-P4-02` | `WS02-P4-02` | `WS02-P4-03` | `WS02-P4-05` |              |
| 2, what the user sets   | `WS01-P4-03` | `WS02-P2-05` | `WS02-P4-01` | `WS02-P4-06` | `WS02-P4-04` |              |
| 3, harness              | `WS05-P2-02` | `WS04-P4-01` | `WS04-P4-03` | `WS03-P4-01` | `WS05-P4-01` | `WS04-P4-02` |
| Fill, when a lane waits | `WS11-P2-01` | `WS03-P2-02` |              |              |              |              |

**Can start first, in parallel:** `WS01-P4-01`, `WS01-P4-03` and `WS05-P2-02`. The first two both change `packages/spec-schema` and `specs/dist`: the one that merges second runs `pnpm specs:gen` again and never merges generated files by hand.

**Must be in sequence:** ten of the 18 cards are security cards and merge one at a time, so review sets the pace. The shortest way to the exit is `WS01-P4-01`, `WS01-P4-02`, `WS02-P4-02`, `WS02-P4-03`, `WS02-P4-05`, with `WS01-P4-03`, `WS02-P4-01`, `WS02-P4-06`, `WS02-P4-04`, `WS04-P4-01` and `WS04-P4-03` beside it, then `WS05-P4-01`.

**Not on the way to the exit:** `WS05-P2-02` (the skeleton already places tasks), `WS04-P4-02`, `WS02-P2-05`, `WS03-P2-02` and `WS11-P2-01`. If the week gets short, compaction is cut first. `WS03-P4-01` is not on the way either, but taint is never cut, so it is done before the step closes.

The rules of A1 hold, with these changes:

- ADR numbers are reserved: 0049 for `WS01-P4-01`, 0050 for `WS01-P4-03`, 0051 for `WS02-P4-03`, 0052 for `WS03-P2-02`. Any other card takes 0053 or later.
- The next free store migration is version 10. A card that needs one takes the number after the highest on `main` when it merges.
- Lane 1 and lane 2 both touch `apps/host/src/harness/**` and the tool table in `apps/host/src/mcp/server`. Lane 1 has the right of way there. Lane 2 has it in `apps/host/src/cli/**`.
- Many cards need a file outside one package, because a tool has a spec, a handler and a line in the CLI. The card's `paths` say which. Stop when another one is needed.
- After the last card of A2, one session writes the cards of A3 for review.

### Findings that the A2 cards build on

- **Nothing asks for approval yet.** The registry has no check for a `permission` object, so none can become active, and the tools that exist are allowed by default (`WS02-P4-01`).
- **A user's own agent cannot call a model.** hostd takes its prompt as `local_only`, and no job in the shipped routing has that class (`WS01-P4-01`, `WS02-P4-06`).
- **No record can enter the node.** The store keeps shifts, tasks and plan blocks, but nothing creates them. `propose` is the first way in (`WS02-P4-03`).
- **The design applies a reversible change at once, with a 10-second undo.** There is no undo yet, so `WS02-P4-03` asks for every Proposal.
- **The main agent does not know which agents exist.** Its prompt says that there are none (`WS04-P4-03`, `WS05-P4-01`).
- **hostd sends an agent only its own prompt and the message.** `system/harness.md` and HOME.md are not in the context yet (`WS04-P4-01`).

Known gaps without a card in A2:

- `hn setup`, `hn ask` and `hn memory` ran against a real cloud provider for the first time on 2026-12-26. Approvals and a spent budget have not been seen there yet.
- hostd needs the port of the local model server at each start (`HN_LLAMA_PORT`). It fits the services of step A3.
- A conversation over several questions is not kept: each `hn ask` starts fresh. It has to come before the Ask screen of step A4.
- The maintainer records evals through the real hostd with `WS11-P1-04`, which is still open. Until then the cards measure prompts on local models.

## A3: tray, services and UI foundation

The cards are in the front matter of the workstream that each ID names. Their status is in [STATUS.md](STATUS.md#step-a3-done-2026-12-29-tray-services-and-ui-foundation). The maintainer merged them on 2026-12-27 (#169).

What each point of the plan became:

| Point                                                              | Cards                                                  |
| ------------------------------------------------------------------ | ------------------------------------------------------ |
| Tray on Windows and Linux, a local client of hostd                 | `WS10-P2-05`, `WS10-P2-06`, `WS10-P2-07`               |
| hostd as a service on Linux and Windows                            | `WS10-P2-01`, `WS02-P2-06`, `WS10-P2-03`, `WS10-P2-04` |
| Installers, unsigned; the updater; going back                      | `WS10-P2-02`, `WS10-P2-08`, `WS10-P2-09`, `WS10-P2-10` |
| Nightly matrix and release dry run, deferred from P0               | `WS10-P0-04`, `WS10-P0-05`                             |
| Docker image                                                       | `WS10-P2-11`                                           |
| `surface/1`                                                        | `WS01-P3-01`                                           |
| `spec-runtime`, components and `spec-renderer`                     | `WS07-P2-01`, `WS07-P3-01` to `WS07-P3-03`             |
| Windows jail ([ADR-0052](../adr/README.md#adr-0052))               | `WS03-P2-03` to `WS03-P2-07`                           |
| Left open by A2: conversations, today's date, wrong tool arguments | `WS01-P4-04`, `WS02-P4-07`, `WS04-P4-04`, `WS04-P4-05` |

### Lanes for A3

| Lane                    | 1st          | 2nd          | 3rd          | 4th          | 5th          | 6th          | 7th          | 8th          |
| ----------------------- | ------------ | ------------ | ------------ | ------------ | ------------ | ------------ | ------------ | ------------ |
| 0, Windows jail, first  | `WS03-P2-03` | `WS03-P2-05` | `WS03-P2-04` | `WS03-P2-07` | `WS03-P2-06` |              |              |              |
| 1, desktop app          | `WS10-P2-01` | `WS10-P2-05` | `WS10-P2-06` | `WS10-P2-07` | `WS10-P2-08` | `WS10-P2-09` | `WS10-P2-10` |              |
| 2, node as a service    | `WS02-P2-06` | `WS10-P2-02` | `WS10-P2-03` | `WS10-P2-04` | `WS10-P0-05` | `WS10-P0-04` | `WS10-P2-11` |              |
| 3, UI and harness       | `WS01-P3-01` | `WS07-P2-01` | `WS07-P3-01` | `WS07-P3-02` | `WS07-P3-03` | `WS04-P4-04` | `WS01-P4-04` | `WS02-P4-07` |
| Fill, when a lane waits | `WS04-P4-05` |              |              |              |              |              |              |              |

**The Windows jail goes first** (maintainer, 2026-12-27). Lane 0 holds the place for security cards until `WS03-P2-06` is merged: no other security card starts before that. `WS03-P2-03` and `WS03-P2-05` show early whether the AppContainer holds. If it does not, the lane stops and the maintainer decides how to go on. `WS03-P2-05` found one gap: two hostile children that work together can share files and memory. The maintainer decided on 2026-12-27 to go on, and that hostd treats such children as one (`WS03-P2-07`).

**Can run beside lane 0:** the cards that are not security cards. `WS10-P2-01` and `WS01-P3-01` can start at once and share no source files with it. Then come `WS07-P2-01`, `WS07-P3-01` to `WS07-P3-03`, `WS04-P4-04`, and `WS10-P2-02` once ADR-0054 is accepted. **After lane 0**, lane 2 starts with `WS02-P2-06` and lane 1 goes on with `WS10-P2-05`.

**Must be in sequence:** 19 of the 28 cards are security cards and merge one at a time, so review sets the pace again. Without lane 0, the way to the exit is 14 cards, seven of them security cards: `WS10-P2-01` to `WS10-P2-08`, `WS02-P2-06`, `WS01-P3-01`, `WS07-P2-01` and `WS07-P3-01` to `WS07-P3-03`.

**Not on the way to the exit:** the updater and going back (`WS10-P2-09`, `WS10-P2-10`), Docker, the two P0 cards and the harness cards. If the week gets short, they go on beside A4. `WS01-P4-04`, `WS02-P4-07` and `WS04-P4-04` come first among them: the Ask screen and "plan my days" of A4 need them. The Windows jail is never replaced by an unjailed start (C-07).

The rules of A1 hold, with these changes:

- ADR-0054 is reserved for `WS10-P2-01`. Any other card takes 0055 or later. `WS10-P2-02` and all that build on it wait until the maintainer has accepted ADR-0054.
- The next free store migration is the number after the highest on `main` when the card merges.
- `apps/desktop/**` and `.github/**` are sensitive paths, so most PRs of lanes 1 and 2 need a Security review block, also those of cards that are not security cards.
- Lane 1 has the right of way in `apps/desktop/src-tauri/**`, `Cargo.toml` and `ci.yml`, lane 2 in the rest of `apps/desktop/**` and in `apps/host/src/cli/**`.
- `WS01-P3-01`, `WS01-P4-04` and `WS04-P4-04` all change `packages/spec-schema` and `specs/dist`. The one that merges later runs `pnpm specs:gen` again and never merges generated files by hand.
- After the last card of A3, one session writes the cards of A4 for review.

### Findings that the A3 cards build on

- **A Windows Service does not fit ADR-0046 as it is.** hostd must run as the user's own account, and a service with such an account needs its password. A task at logon needs none. `WS10-P2-01` compares the ways and the maintainer decides.
- **The Tauri updater replaces the app's package, not a running service,** and going back to the previous version is ours to build (`WS10-P2-01`, `WS10-P2-10`).
- **`requireSignedVersion` is off by default.** Version 2.12.0 closed CVE-2026-95625 only for those who switch it on ([entry](https://app.opencve.io/cve/CVE-2026-95625)). The version on 2026-12-27 is [2.14.1](https://v2.tauri.app/release/updater/all-versions/).
- **On Linux a click on a tray icon sends no event,** and the icon may not show without a menu ([tray-icon](https://docs.rs/crate/tray-icon/0.24.0/source/src/lib.rs)). So everything is a menu item.
- **Ubuntu 24.04 stops bubblewrap from making user namespaces.** The installer needs an AppArmor profile, as P0-SPK-c did.
- **A container may refuse the jail** for the same reason. `WS10-P2-11` finds out which rights it needs.
- **CP-SAT is linked on Linux only** ([ADR-0053](../adr/README.md#adr-0053)). The solver on Windows is the skeleton, which places tasks but does not optimise.
- **The 10 components are enough for Today.** Ask and Approvals are screens of the app, not surfaces. The other 15 of `WS07-P2` wait until a surface needs them.
- **The date is not in the context,** so an agent cannot know what "tomorrow" is.
- **Llama 3.1 8B sends nested tool arguments as text in quotes.** hostd refuses them and the model repeats the call. With lists repaired by hand, one of seven tries reached an approval, so `WS04-P4-05` helps but does not make an 8B model a good planner.

Known gaps without a card in A3:

- The bridge between the page in the window and hostd comes with the Expo app in A4. Until then a fixture surface is shown by the renderer's tests, not in the app.
- llama-server is not in the bundle. The user starts a model server, as today.
- With all tools the first answer of an 8B model on four cores takes 4 to 5 minutes, close to hostd's limit of 300 seconds.
- The description of `run_subagent` still says that the main agent gets a summary.
- Before any public release: the licence check of the libraries in the OR-Tools wheel, the updater key (`WS10-P0-06`) and the signing route.
- `WS11-P1-04`, recording evals through the real hostd, is still open.

## A4: desktop UI

The cards are in the front matter of the workstream that each ID names. Their status is in [STATUS.md](STATUS.md#step-a4-done-2027-01-01-desktop-ui). The maintainer approved them on 2026-12-29, for two lanes.

What each point of the plan became:

| Point                                                                | Cards                                                  |
| -------------------------------------------------------------------- | ------------------------------------------------------ |
| Expo app with its web export inside Tauri, and its bridge to hostd   | `WS08-P3-01`, `WS10-P3-01`                             |
| Ask, with the run's progress and its answer                          | `WS08-P3-02`                                           |
| Approvals: what, why, and approve or reject                          | `WS08-P3-03`                                           |
| Today, fed by the core pack                                          | `WS01-P3-02`, `WS02-P3-01`, `WS05-P3-01`, `WS08-P3-04` |
| The exit of the step, tested in the real window                      | `WS11-P3-01`                                           |
| Settings: state, memory, model, provider key and budgets             | `WS08-P3-05`, `WS01-P3-03`, `WS02-P3-02`, `WS08-P3-07` |
| Install smoke                                                        | `WS11-P2-02`                                           |
| Left open by A3: conversations, two gaps of the jail, container text | `WS08-P3-06`, `WS02-P2-07`, `WS03-P2-08`, `WS02-P4-08` |

Sources wait for the first connector, in step D.

### Lanes for A4

| Lane               | 1st          | 2nd          | 3rd          | 4th          | 5th          | 6th          | 7th          | 8th          | 9th          |
| ------------------ | ------------ | ------------ | ------------ | ------------ | ------------ | ------------ | ------------ | ------------ | ------------ |
| 1, the app         | `WS08-P3-01` | `WS10-P3-01` | `WS08-P3-02` | `WS08-P3-03` | `WS08-P3-04` | `WS11-P3-01` | `WS08-P3-05` | `WS08-P3-07` | `WS08-P3-06` |
| 2, hostd and specs | `WS01-P3-02` | `WS02-P3-01` | `WS05-P3-01` | `WS01-P3-03` | `WS02-P3-02` | `WS02-P2-07` | `WS03-P2-08` | `WS11-P2-02` | `WS02-P4-08` |

**Can start now, in parallel:** `WS08-P3-01` and `WS01-P3-02`. They share no source files.

**Where the lanes meet:** `WS08-P3-04` (Today) needs `WS05-P3-01`. `WS08-P3-07` (setup) needs `WS02-P3-02`. Both come later in lane 1 than the card they need in lane 2, so lane 1 waits only if lane 2 falls behind. It then takes `WS08-P3-05` or `WS08-P3-06` first.

**The way to the exit** is the first six cards of lane 1 and the first three of lane 2. Five of the nine are security cards. 13 of the 18 are, so review sets the pace again.

**Not on the way to the exit:** the other nine cards. If the week gets short, they go on beside step B, which starts when the Mac is there.

The rules of A1 hold, with these changes:

- Instead of the second half of rule 1: a session may build a security card while the other lane's security PR is open. Its own PR stays a draft until that one is merged; then it merges `main` in and marks the PR ready. So security PRs are still reviewed and merged one at a time.
- ADR-0055 is reserved for `WS01-P3-03`. `WS02-P3-02` and `WS08-P3-07` wait until the maintainer has accepted it.
- Lane 1 has the right of way in `apps/client/**`, `apps/desktop/src-tauri/**` and `ci.yml`, lane 2 in `packages/spec-schema/**`, `specs/**`, `apps/host/**` and `nightly.yml`. `WS08-P3-03` and `WS08-P3-06` touch `apps/host/src/cli/**`: keep those changes small.
- `packages/testkit/**` is shared: whoever merges later merges `main` in and runs its tests again. Generated files are never merged by hand; `pnpm specs:gen` writes them.
- After the last card on the way to the exit, one session writes the cards of B for review.

### Few CI runs

A full run is about 65 minutes of machine time in 15 jobs, most of it for the jail and the installers (#202). The workflows leave out what a change does not need ([13-deployment](../architecture/13-deployment.md)). The sessions do the rest:

1. Open every PR as a draft. Run `pnpm verify` locally, get the reviewers' verdicts and complete the body before marking it ready, so that the full run happens once.
2. After that, collect fixes into one push. An edit of the body or a label also starts a full run: put the PR back to draft first when more than one is coming.
3. No PR only for `STATUS.md` or a log entry. It goes into the PR of the card, or into the next one.
4. No nightly run by hand, unless the card changes the nightly run or needs a machine that no PR job has.
5. Before the exit of the step, start one full run of `ci` by hand on `main`: a merge no longer repeats the long jobs there.
6. When one job fails for want of a machine, start that job again, not the run.

### Findings that the A4 cards build on

- **The Expo web export fits the window.** A trial with Expo 58.1.5 and our packages gave one script file of about 1 MB and no request to the outside.
- **The content policy of the window needs a hash, not `unsafe-inline`.** react-native-web adds an empty style element and fills it by script. With `style-src 'self'` it is blocked, and with the hash of the empty element it works in Chromium. The `expo-reset` style in `index.html` needs its own hash or a file. WebKitGTK and WebView2 are not tested yet (`WS08-P3-01`).
- **The app can be newer than the hostd that runs,** right after an update. It must say so instead of failing (`WS10-P3-01`).
- **The registry can check packs, agents, memory and permissions only,** not queries or surfaces (`WS01-P3-02`, `WS02-P3-01`).
- **`hn setup` opens the vault while hostd is stopped,** so a provider key has never crossed the local contract. `WS01-P3-03` decides whether it may.
- **An earlier answer is left out for privacy without a word** when a conversation goes on with another model (`WS08-P3-06`).
- **On Windows the solver counts for the other agents only after its answer** (`WS03-P2-08`).

Decided with the cards: Today ships with the app in the core pack and has no buttons. The setup screen comes after the exit. Text that the user pastes into Ask counts as typed. The day planner is still added with `hn agents add`.

Known gaps without a card in A4:

- Really erasing a deleted conversation needs an ADR (step E). So do a hostd that hangs, and a version that has updated the database and then cannot serve.
- Before the first public release, a person checks the licences of the bundled libraries. Before the first signed one, the maintainer decides about the WebView2 download, which shows no signature check.
- A real signed update on Linux and Windows waits for the updater key (`WS10-P0-06`).
- `P2-GATE-02` needs a green nightly job `rollback` on `main`.
- The description of `run_subagent` still says that the main agent gets a summary.
- `WS11-P1-04`, recording evals through the real hostd, is still open.

**If there is time, in this order:** `search` with local embeddings, the pack-architect (`WS05-P4`), the relay and Noise pairing (`WS09-P1-01`, `WS09-P3`). They have no cards yet.

## A5: connectors and packs

The cards are in the front matter of the workstream that each ID names. Their status is in [STATUS.md](STATUS.md#current-step-a5-connectors-and-packs). The Mac is not there yet, so the maintainer chose on 2027-01-02 to take the first connector and the packs before step B.

| Point                                                             | Cards                                                  |
| ----------------------------------------------------------------- | ------------------------------------------------------ |
| First, because the vault will hold tokens: Bun's own variables    | `WS02-P2-09`                                           |
| What a connector is, how private its answers are (OQ-17), pinning | `WS01-P5-01`, `WS06-P5-01`                             |
| Connectors in a running hostd, and `hn connectors`                | `WS01-P5-02`, `WS02-P5-01`                             |
| Hostile servers and conformance, before any real server           | `WS11-P5-01`                                           |
| Signing in, and tokens                                            | `WS02-P5-02`, `WS02-P5-03`                             |
| Agents use connectors, and the first real one                     | `WS04-P5-01`, `WS06-P5-02`                             |
| The exit of the step                                              | `WS11-P5-02`                                           |
| Packs as one unit                                                 | `WS05-P4-02`, `WS01-P4-05`, `WS02-P4-09`, `WS05-P4-03` |
| Names replaced before data goes to the cloud                      | `WS03-P5-01`                                           |

### One lane for A5

One session takes the 16 cards in the order of the table in [STATUS.md](STATUS.md#current-step-a5-connectors-and-packs). The first 11 lead to the exit. 14 are security cards, so review sets the pace.

- **When the Mac arrives,** the session finishes its open card and step B starts. Connectors are of use without the packs.
- **`WS03-P5-01` can wait, but not for long.** Until it is done, only the maintainer uses a connector. When titles of appointments must not reach a cloud model either, it moves before `WS06-P5-02`. The cards before that stay as they are.
- **`WS04-P5-01` builds on prompt 0.7.0** of the main agent (#228), which makes dated shifts records.

The rules of A1 and the section on few CI runs hold, with these changes:

- The maintainer works on the UI at the same time and has `apps/client/**`, `packages/spec-renderer/**`, `packages/ui-catalog/**` and `packages/tokens/**`. No card of A5 changes them. What the UI needs from hostd or the local contract goes through the lane. A screen for connectors has no card yet.
- ADR numbers are reserved: 0057 for `WS01-P5-01`, 0058 for `WS02-P5-02`, 0059 for `WS06-P5-02`, 0060 for `WS01-P4-05`, 0061 for `WS03-P5-01`. Any other card takes 0062 or later.
- After `WS11-P5-02`, one session writes the cards of the next step for review.

### Findings that the A5 cards build on

- **The MCP client is there and nothing uses it.** hostd starts with an empty list of servers, and the registry cannot check an `mcp_server`. The client checks neither `integrity` nor the pinned hash (`WS06-P5-01`).
- **The client guesses how private an answer is** from what the server may receive (`WS01-P5-01`).
- **Our client speaks MCP up to 2025-11-25.** The version 2026-07-28 drops the opening handshake ([changelog](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/specification/2026-07-28/changelog.mdx)). Servers on the official SDK take both by default ([guide](https://ts.sdk.modelcontextprotocol.io/v2/migration/support-2026-07-28)). Google's server is not tested (`WS06-P5-02`).
- **Google has a Calendar MCP server** with read-only scopes and a client of the user's own project ([guide](https://developers.google.com/workspace/calendar/api/guides/configure-mcp-server)). It needs no verified client of ours. Not confirmed: whether it takes a way back to the user's own machine (`WS02-P5-02`).
- **Nothing replaces names before data goes to a cloud model,** although [privacy.md](../design/privacy.md) says so. What the user types goes there as it is, too (`WS03-P5-01`).
- **An approval names its run and not its conversation** (`WS01-P5-02`).
- **A new plan can lie on top of blocks of an earlier one** (seen in the try of step A4). The prompts avoid it since #229, and a second try passed. hostd does not enforce it, and no card has that yet.
- **A pack cannot be installed as a whole.** hostd takes queries and surfaces only from the core pack, and a user adds one agent or rule at a time.

Not in A5: the pack-architect with its catalog tools, `core.PackDraft`, evals through the real hostd (`WS11-P1-04`) and its 40 intents, of which 2 exist; rules in packs, for which ADR-0028 is still Proposed; the quarantined reader and Gmail, which need a local model that passes its evals; Drive; writing to a calendar; and local servers that need the network, which need an ADR first. The pack-architect is the natural next step if the Mac is still not there.

## B to E

- **B, macOS:** `WS03-P1-03` Seatbelt backend, keychain, launchd, `WS10-P0-03` notarized binary, signed installer, install smoke.
- **C, phones:** relay and QR pairing, signed 48-hour bundle, Android, push, widgets, then iOS.
- **D, the other connectors:** a screen for connectors, Google Drive, the quarantined reader, Gmail, local servers that need the network, and the canary corpus of the egress audit. It needs neither a Mac nor a phone and can move earlier.
- **E, v1:** pack-architect evals, activation pipeline and CEL rules if still open, backups, Doctor, staged rollout, stack traces of every failed update (OQ-18), 14-day dogfood run. Plan the updates and these reports together, close to v1.

### Local models, in step E

The maintainer asked for it on 2026-12-31: evals find the smallest local model that can do the private work, and cloud models do the rest. [local-model-evals.md](local-model-evals.md) has the plan. Two parts come earlier: names replaced before data goes to the cloud (`WS03-P5-01`, step A5), and a provisional model for the reader of step D.

### Onboarding, in step E

The maintainer asked for it on 2026-12-31. It comes once the app, the connectors and packs (plugins in Claude Code's words) are there, because it only leads through what they already do. Its cards are written with those of step E, after C and D and the pack-architect. Until then the Settings screen and `hn setup` are the way in.

What a new user goes through, in the app:

1. **This machine.** Doctor says whether agents can run here, and what to do if not.
2. **A model.** A local one, or a cloud provider with its key and budgets, in the window that ADR-0055 describes. It says what stays on the machine and what may leave it.
3. **Sources.** Connect a calendar or another service, one at a time, each with its own install card.
4. **A first pack.** The user says what they want help with, the pack-architect drafts a pack, and the user sees what it may do before it is switched on. The app suggests no ready-made pack.
5. **A phone,** paired by QR code.
6. **A first question,** whose answer or plan shows in Today.

What the cards must keep:

- Only the model is needed to go on. Every other step can be skipped and found again in Settings, and a flow that was left goes on where it stopped.
- It uses the screens, checks and requests of Settings, Sources and the pack install, and has no way of its own around them. No step approves several things at once ([C-13](../../CONSTRAINTS.md#c-13)).
- No account, and nothing about its use is sent anywhere ([C-20](../../CONSTRAINTS.md#c-20)).
- A user who has only installed the app gets from the first start to a first answer without a terminal, tested on each desktop system.

## Checkpoints and cuts

| Date     | Question                                     | If not                                                                        |
| -------- | -------------------------------------------- | ----------------------------------------------------------------------------- |
| 2 Jan    | Does `hn ask` go through a running hostd?    | A3 cannot start. Move `WS02-P2-03` and `WS02-P2-04` behind it                 |
| 9 Jan    | Does a plan go from subagent to approval?    | Cut in this order: Windows Service, Sources screen, Docker image, compaction  |
| 16 Jan   | Does the tray control hostd on both systems? | Linux first; the Windows tray follows in A4                                   |
| Mac here | Is A4 done?                                  | Start B anyway. It is mostly Rust and release work, and can run beside the UI |

Not cut: approvals, the jail, taint, replay, and the Ask and Approvals screens.

## Start now, because others are slow

| Item                                                      | Blocks                              |
| --------------------------------------------------------- | ----------------------------------- |
| Apple Developer Program                                   | Signing in B, iOS in C              |
| Windows signing route                                     | Any public Windows installer        |
| Name check, domain, `security@`, privacy-policy page      | Google verification and both stores |
| Google Play Console (closed test: 12 testers for 14 days) | Android release in C                |
| Google OAuth verification                                 | Calendar and Drive for others in D  |

Details: [procurement](../ops/procurement.md).

## Risks of this order

- **The agent comes before the phone brief.** The old plan showed a hand-written pack on a phone first, to prove the value before the model quality. Here A4 proves it on the desktop with the same day-planner pack.
- **Small local models.** `hn ask` with 3B and 8B models chose the wrong tool on 2026-12-25. `WS05-P2-01` fixes the prompt, and `WS03-P2-01` allows a stronger model.
- **Late macOS surprises.** The jail's limits work differently there. P0-SPK-a1 and P0-SPK-c passed on macOS runners, which lowers this risk but does not remove it.
- **Security review piles up.** Most of A1 and A2 is on sensitive paths and merges one PR at a time.
