# Accelerated implementation plan

Status: plan of record since 2026-12-26 · Owner: WS00 · Scope is unchanged: [roadmap.md](roadmap.md) · Gates: [phases.yml](phases.yml) · Live status: [STATUS.md](STATUS.md)

This is the order of work after P1. Scope, constraints and gates have not changed. [implementation-steps.md](implementation-steps.md) is the original order and stays as a reference for what each phase holds.

## Why the order changes

- A Mac is expected between 18 and 31 January 2027. The macOS jail, launchd service, signing and iOS wait for it. Android could start without it, but waits too (maintainer, 2026-12-26).
- hostd, the agent harness, the tray and the desktop UI need no Mac. The desktop UI is the Expo web export inside Tauri, so it also builds much of the phone app.
- The P1 task cards took about four days, not six weeks. The dates below assume that pace. They are targets, not estimates: later work has more UI and OS work in it, and human review is the bottleneck.

The working rules of the old plan hold: one task is one PR, at most 3 open agent PRs, `security: true` PRs merge one at a time, and never-cut items stay.

## Steps

| Step | Dates           | Goal                                | From the old plan                        | Exit                                                                                             |
| ---- | --------------- | ----------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------ |
| A1   | 27 Dec to 2 Jan | hostd that can be used every day    | P1 gate, part of P2                      | A question, an approval and a saved note go through one running hostd; a bad start rolls back    |
| A2   | 3 to 9 Jan      | Agent harness                       | P4 without the pack-architect; P2 solver | On Linux, a subagent proposes a plan, `solve` places it and the user approves it in the CLI      |
| A3   | 10 to 16 Jan    | Tray, services, UI foundation       | P2 without macOS; first half of P3 UI    | Installs on Windows and Linux; quitting the tray leaves hostd running; a fixture surface renders |
| A4   | 17 to 23 Jan    | Desktop UI                          | P3 without phones and relay              | "Plan my days around my shifts" is asked, approved and shown in Today, all in the desktop app    |
| B    | Mac + 1 week    | macOS                               | macOS part of P2                         | `P2-GATE-01` to `P2-GATE-03`, and the macOS boundary suite                                       |
| C    | after B         | Relay, Android, then iOS            | rest of P3; iOS from P6                  | `P3-GATE-01` to `P3-GATE-03`                                                                     |
| D    | beside C        | Connectors                          | P5                                       | `P5-GATE-01` to `P5-GATE-04`                                                                     |
| E    | after C and D   | Pack-architect if still open, to v1 | rest of P4; P6                           | `P4-GATE-01` to `P4-GATE-04`, `P6-GATE-01` to `P6-GATE-07`                                       |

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

The cards are in the front matter of the workstream that each ID names. Their status is in [STATUS.md](STATUS.md#current-step-a2-agent-harness). The maintainer reviewed and merged them on 2026-12-26.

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

1. `WS10-P2` Tauri tray on Windows and Linux, as a local client of hostd. Every action is also a menu item.
2. `WS10-P2` systemd unit and Windows Service. Without a Windows jail the service still runs hostd, but starts no agents (C-07). The jail is `WS03-P2-03` and `WS03-P2-04`, once the maintainer has accepted [ADR-0052](../adr/README.md#adr-0052).
3. `WS10-P2` Installers, unsigned, and the updater with `requireSignedVersion` (C-22). They are for testing and are not published.
4. `WS10-P0-04`, `WS10-P0-05` Nightly build matrix and release dry run, both deferred from P0.
5. `WS10-P2` Docker image with a non-root user.
6. `WS01-P3` `surface/1` schema.
7. `WS07-P1-01`, `WS07-P2`, `WS07-P3` Tokens, `spec-runtime`, `spec-renderer` and only the catalog components that A4 uses.

## A4: desktop UI

1. `WS08-P3` Expo app with its web export inside Tauri. No phone build yet.
2. Ask, with the run's progress and its answer.
3. Approvals: what, why, and approve or reject.
4. Today, fed by `WS05-P3` the day-planner reference pack.
5. Sources and settings: model, provider key, budget, memory.
6. `WS11-P2` Install and rollback smoke tests on Windows, Linux and Docker.

**If there is time, in this order:** `search` with local embeddings, the pack-architect (`WS05-P4`), the relay and Noise pairing (`WS09-P1-01`, `WS09-P3`).

## B to E

- **B, macOS:** `WS03-P1-03` Seatbelt backend, keychain, launchd, `WS10-P0-03` notarized binary, signed installer, install smoke.
- **C, phones:** relay and QR pairing, signed 48-hour bundle, Android, push, widgets, then iOS.
- **D, connectors:** pinning and drift, the data class of answers (OQ-17), Google Calendar and Drive, quarantined reader, Gmail. It needs neither a Mac nor a phone and can move earlier.
- **E, v1:** pack-architect evals, activation pipeline and CEL rules if still open, backups, Doctor, staged rollout, stack traces of every failed update (OQ-18), 14-day dogfood run. Plan the updates and these reports together, close to v1.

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
