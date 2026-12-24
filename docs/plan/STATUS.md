# Status

Current phase: P1 (in progress; P0 gate still open, week 3 deferred)
Current task: WS03-P1-08 (launcher: limits, cleanup, OS user)
Last gate review: none
Scope valves applied: none
Updated: 2026-12-24

Update this file in the same PR as the work it reports (definition of done). `/phase-status Pn` checks gates against evidence and edits this file. The SessionStart hook prints the first two lines.

## Phases

| Phase | Title                                   | Weeks | Milestone | Status                       | Gate review |
| ----- | --------------------------------------- | ----- | --------- | ---------------------------- | ----------- |
| P0    | Foundations + spike                     | 3     | M0        | open (weeks 1 and 3 partial) | —           |
| P1    | Host kernel + sandboxed harness runtime | 6     | M1        | in progress                  | —           |
| P2    | Desktop ship + service                  | 3     | M2        | not started                  | —           |
| P3    | Clients + surfaces                      | 6     | M3        | not started                  | —           |
| P4    | Runtime registry + agents               | 5     | M4        | not started                  | —           |
| P5    | Connectors                              | 4     | M5        | not started                  | —           |
| P6    | Hardening to v1                         | 4     | M6        | not started                  | —           |
| P7    | v1.1 skills import                      | 3     | M7        | not started                  | —           |

Status values: not started · in progress · gate review · done · re-baselined.

## P0 gate checklist

Evidence = CI run link, ADR link or file path.

- [ ] P0-GATE-01 ADR-0003 decided (no longer Proposed) with the evidence table for P0-SPK-a1, a2, a3, c, d. Evidence:
- [ ] P0-GATE-02 Spike b runtime (Bun or Node) recorded in ADR-0005. Evidence:
- [ ] P0-GATE-03 `pnpm specs:check` green in CI on spec-schema v0. Evidence:
- [ ] P0-GATE-04 `ci-ok` is the only required check on `main`. Evidence:
- [ ] P0-GATE-05 Every dependency-cruiser rule and `repo-guard` subcommand fails on its fixture. Evidence:
- [ ] P0-GATE-06 Nightly six-target matrix green on stubs; release dry run with provenance. Evidence:
- [ ] P0-GATE-07 Procurement started and logged in `docs/ops/procurement.md`. Evidence:
- [ ] P0-GATE-08 Gate review recorded here; P1 cards refreshed. Evidence:

## P0 week 1: open items by priority

Week 1 (bootstrap and spike) is partially complete: spikes a1, a2, b and c pass. WS10-P0-01 is done, so week-2 work is unblocked; the items below do not block it.

1. `WS00-P0-01` in progress. The maintainer answered the open questions ([open-questions.md](open-questions.md#maintainer-answers-2026-12-18)); OQ-01 stays open with the NOTICE TODO. Remaining: file the open-question issues, and freeze the ADR-0003 go/no-go table, the five v1 targets (Windows arm64 descoped, OQ-09) and the RSS budgets. The spike branch already exists, so the "criteria before spike code" ordering cannot be met; the freeze records the maintainer's sign-off on this.
2. `WS10-P0-02` on hold. Publisher type is decided (individual until v0, OQ-02); the rest waits on the maintainer: name and trademark check, domain, `security@`, privacy-policy URL, Apple and Windows signing, GitHub organisation with hardware-key 2FA.
3. `WS10-P0-03` blocked until the Apple Developer account is procured (depends on WS10-P0-02). A failure here means P2 fails, so it runs as soon as the account exists.
4. `WS02-P0-02` a3 deferred: the real Raspberry Pi 4 RSS run is not a priority now. The arm64 runner stand-in peaks at 41 MB against the proposed 150 MB hostd budget.
5. `WS10-P0-01` GitHub protections: rulesets (`ci-ok` required, P0-GATE-04), secret scanning, push protection and private vulnerability reporting need the repo public or on GitHub Pro. Re-run `gh-bootstrap --rulesets --apply` then.
6. P0-SPK-e Windows sandbox spike (OQ-08), new: decides whether Windows ships jailed in v1 or is dev-only until v1.1.

`WS00-P0-02` (evidence into ADR-0003 and ADR-0005) waits on items 3 and 4; it can record a partial evidence table earlier if the maintainer wants ADR-0005 settled first.

## P0 tasks

| Task       | Title                                                     | Status                              |
| ---------- | --------------------------------------------------------- | ----------------------------------- |
| WS10-P0-01 | Day-1 bootstrap and GitHub setup                          | done                                |
| WS00-P0-01 | Day-1 decisions and ADR-0003 criteria freeze              | in progress                         |
| WS10-P0-02 | Procurement day-1 and week-1 items                        | on hold                             |
| WS02-P0-01 | P0-SPK-a1 SQLCipher + sqlite-vec in a compiled Bun binary | done                                |
| WS02-P0-02 | P0-SPK-a2 keychain + P0-SPK-a3 Pi 4 memory                | partial (a2 done, a3 Pi 4 deferred) |
| WS04-P0-01 | P0-SPK-b Agents SDK on Bun and Node                       | done                                |
| WS03-P0-01 | P0-SPK-c hn-jail feasibility                              | done                                |
| WS10-P0-03 | P0-SPK-d notarize a Bun-compiled binary                   | blocked (Apple Developer account)   |
| WS00-P0-02 | Record spike outcomes in ADR-0003 and ADR-0005            | waiting (WS02-P0-02, WS10-P0-03)    |
| WS01-P0-01 | codegen: Zod to JSON Schema                               | done                                |
| WS01-P0-06 | Tool-name grammar and CoreToolName                        | done                                |
| WS01-P0-03 | spec-schema v0: data model and traits                     | done                                |
| WS01-P0-04 | spec-schema v0: IPC/kernel API and capability manifest    | done                                |
| WS01-P0-02 | typify into hn-specs                                      | done                                |
| WS01-P0-05 | spec-lint, schema-compat, conformance                     | done                                |
| WS03-P0-02 | Boundary rules live with failing fixtures                 | done                                |
| WS03-P0-03 | Depcruise hardening from the WS03-P0-02 review            | done                                |
| WS03-P0-04 | Biome plugins close the boundary lint gaps                | done                                |
| WS11-P0-01 | testkit skeleton                                          | done                                |
| WS11-P0-03 | repo-guard fixture proof                                  | done                                |
| WS10-P0-04 | Nightly six-target matrix                                 | deferred                            |
| WS10-P0-05 | Release dry run with provenance                           | deferred                            |
| WS10-P0-06 | Renovate, ops runbooks, updater key                       | deferred                            |
| WS11-P0-02 | evals skeleton                                            | deferred                            |
| WS00-P0-03 | P0 gate review                                            | deferred                            |

## P1 tasks

Started out of order: the maintainer deferred the P0 week 3 work on 2026-12-22, so P1 cards that depend on `WS00-P0-03` start before the P0 gate review. No P0 gate is waived. `WS11-P1-03` still needs `WS11-P0-02`. Cards without a row are `todo`.

| Task       | Title                                    | Status |
| ---------- | ---------------------------------------- | ------ |
| WS02-P1-01 | @hn/log and Redacted                     | done   |
| WS01-P1-02 | Registry envelope for the 14 kinds       | done   |
| WS02-P1-02 | Store open, platform port and migrations | done   |
| WS01-P1-03 | @hn/validate v0                          | done   |
| WS01-P1-01 | IPC v1 and contract cassettes            | done   |
| WS02-P1-03 | Event log, projectors and state hash     | done   |
| WS02-P1-04 | Vault                                    | done   |
| WS02-P1-05 | Registry state machine                   | done   |
| WS02-P1-06 | Permissions                              | done   |
| WS02-P1-07 | Hooks                                    | done   |
| WS02-P1-08 | Approvals                                | done   |
| WS02-P1-09 | Dispatch and run-scope handles           | done   |
| WS02-P1-11 | Scheduler                                | done   |
| WS01-P1-04 | ModelRouting schema                      | done   |
| WS11-P1-01 | FakeHost and contract cassettes          | done   |
| WS04-P1-01 | @hn/llm and ReplayProvider               | done   |
| WS03-P1-01 | Jail profiles as data                    | done   |
| WS03-P1-02 | Linux backend, fail closed               | done   |
| WS03-P1-04 | Launcher and per-child sockets           | done   |
| WS03-P1-08 | Launcher: limits, cleanup and OS user    | done   |
| WS05-P1-02 | pack-format codec, core pack compiled    | done   |
| WS11-P1-02 | Boundary probe harness                   | done   |
| WS04-P1-02 | agentd skeleton, jailed, tracing off     | done   |

## Log

| Date       | Entry                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 2026-12-24 | WS03-P1-08 done: on Linux each child gets a cgroup with memory, process and CPU limits, or is not started; a killed hostd leaves no child running, and the first launch of the next one removes what it left. Children keep the OS user of hostd (ADR-0041). Stdio MCP servers and manifests moved to the new card WS03-P1-09.                                                                                                                                                                                                       |
| 2026-12-24 | WS02-P1-09 done: hostd answers agentd. Each tool call passes its handle, budget, rules, hooks and approvals before it runs, and every IPC cassette runs against the real host (P1-GATE-03). Tools, stored sessions and the count of model turns at the gateway follow in WS06-P1-01, WS02-P1-10 and WS03-P1-06.                                                                                                                                                                                                                      |
| 2026-12-24 | WS04-P1-02 done: agentd starts only in a jail (or with `HN_DEV_UNJAILED=1` outside CI), refuses an environment with a secret in it, turns SDK tracing off and speaks the host-direction IPC on descriptor 4. No loop yet, so every run is refused. Its test in the real jail ran by hand; the CI `jail` job does not run it yet (WS03-P1-07). `@hn/llm` wants a socket path, but the launcher gives agentd an unnamed socket: on the WS04-P1-03 card.                                                                                |
| 2026-12-24 | WS11-P1-02 done ([#111](https://github.com/pasannissanka/personal-agent/pull/111)): `probeBoundary` in `@hn/testkit` tries a database, `~/.ssh`, a foreign socket, the network and the keychain from inside a child, and counts only an OS denial of a target that unjailed control runs reached before and after. Run by hand as a compiled Bun 1.5.0 child through the launcher in the real Linux jail (`agentd`): all blocked except the keychain, which is `unproven` on a machine without one. The committed run is WS03-P1-07. |
| 2026-12-24 | WS05-P1-02 done ([#113](https://github.com/pasannissanka/personal-agent/pull/113)): `@hn/pack-format` reads and writes packs without loss and compiles the core pack to draft registry objects. Nothing writes that JSON for the host yet: `tools/codegen` has no step for it, and no card names one.                                                                                                                                                                                                                                |
| 2026-12-24 | WS03-P1-04 done ([#112](https://github.com/pasannissanka/personal-agent/pull/112)): the launcher starts agentd and engined through `hn-jail`, each with its own unnamed socket or none. Bun moved to 1.5.0, which starts without `/proc`. Manifests, resource limits and the separate OS user moved to the new card WS03-P1-08.                                                                                                                                                                                                      |
| 2026-12-23 | WS03-P1-02 done ([#110](https://github.com/pasannissanka/personal-agent/pull/110)): `hn-jail` runs a child on Linux under bubblewrap, Landlock (ABI 4 floor) and seccomp, or refuses with a typed reason. Raspberry Pi OS kernels have no Landlock, so children are refused there; Bun 1.4.4 needs `/proc/self/maps`, which no profile grants (on the WS03-P1-04 card).                                                                                                                                                              |
| 2026-12-23 | WS04-P1-01 done ([#109](https://github.com/pasannissanka/personal-agent/pull/109)): `@hn/llm` calls models through the host `/llm` route only, with a job's own fallback list, and `ReplayProvider` replays cassettes by request hash. Tested against a fake host; the real route is WS03-P1-05.                                                                                                                                                                                                                                     |
| 2026-12-23 | WS03-P1-01 done ([#105](https://github.com/pasannissanka/personal-agent/pull/105)): four jail profiles as data, a strict parser and the macOS Seatbelt renderer, with golden files. Nothing applies a profile yet (WS03-P1-02, WS03-P1-03).                                                                                                                                                                                                                                                                                          |
| 2026-12-23 | WS11-P1-01 done ([#107](https://github.com/pasannissanka/personal-agent/pull/107)): `FakeHost` and `FakeAgent` in `@hn/testkit` play either side of an IPC cassette, with a readable diff on a mismatch. The run against the real hostd, and with it P1-GATE-03, moved to WS02-P1-09.                                                                                                                                                                                                                                                |
| 2026-12-23 | WS01-P1-04 done ([#106](https://github.com/pasannissanka/personal-agent/pull/106)): `model-routing` v0; a cloud tier cannot be cleared for `local_only`, and an active file has no placeholders. The default `maxBudget` has no amount yet (OQ-14).                                                                                                                                                                                                                                                                                  |
| 2026-12-23 | WS02-P1-11 done ([#104](https://github.com/pasannissanka/personal-agent/pull/104)): schedules as events, one firing after a sleep for the latest missed slot, next slots stored so that replay needs no clock (ADR-0040).                                                                                                                                                                                                                                                                                                            |
| 2026-12-23 | WS02-P1-08 done ([#103](https://github.com/pasannissanka/personal-agent/pull/103)): approvals bound to one call and used once (ADR-0039).                                                                                                                                                                                                                                                                                                                                                                                            |
| 2026-12-23 | WS02-P1-07 done ([#102](https://github.com/pasannissanka/personal-agent/pull/102)): built-in hooks on lifecycle events, tighten-only; the list is empty for now.                                                                                                                                                                                                                                                                                                                                                                     |
| 2026-12-23 | WS02-P1-06 done ([#101](https://github.com/pasannissanka/personal-agent/pull/101)): permission rules (strictest wins) and run scopes; C-12 now says that the class default applies when no rule matches.                                                                                                                                                                                                                                                                                                                             |
| 2026-12-23 | WS02-P1-05 done ([#100](https://github.com/pasannissanka/personal-agent/pull/100)): registry events and lifecycle, one active version per object (ADR-0038).                                                                                                                                                                                                                                                                                                                                                                         |
| 2026-12-23 | WS02-P1-04 done ([#99](https://github.com/pasannissanka/personal-agent/pull/99)): vault with one node key per database in the OS keychain, secrets sealed in the store (ADR-0037).                                                                                                                                                                                                                                                                                                                                                   |
| 2026-12-23 | WS02-P1-03 done ([#98](https://github.com/pasannissanka/personal-agent/pull/98)): append-only event log, entity projection and state hash (ADR-0036); `zod` on the host allowlist.                                                                                                                                                                                                                                                                                                                                                   |
| 2026-12-23 | WS01-P1-01 done ([#96](https://github.com/pasannissanka/personal-agent/pull/96), [#97](https://github.com/pasannissanka/personal-agent/pull/97)): IPC v1 with `run.pause`, approval ids and contract cassettes (ADR-0034, ADR-0035); `schema-compat` refuses a breaking spec change without a version bump.                                                                                                                                                                                                                          |
| 2026-12-23 | WS01-P1-03 done ([#95](https://github.com/pasannissanka/personal-agent/pull/95)): `validate()`, tool-name and data-class checks in `@hn/validate`.                                                                                                                                                                                                                                                                                                                                                                                   |
| 2026-12-22 | WS02-P1-02 done ([#94](https://github.com/pasannissanka/personal-agent/pull/94)): encrypted store on its own SQLite build through `bun:ffi` (ADR-0033), expand-only migrations, `PlatformPort` key interface, `hostd self-test`.                                                                                                                                                                                                                                                                                                     |
| 2026-12-22 | WS01-P1-02 done ([#93](https://github.com/pasannissanka/personal-agent/pull/93)): `registry-object` v0, one envelope for the 14 kinds; bodies are stubs until P4.                                                                                                                                                                                                                                                                                                                                                                    |
| 2026-12-22 | WS02-P1-01 done ([#92](https://github.com/pasannissanka/personal-agent/pull/92)): `@hn/log` structured logger with a field allowlist and no message field; `Redacted<T>`. The `apps/host` half of the C-26 test is still to come.                                                                                                                                                                                                                                                                                                    |
| 2026-12-22 | Maintainer deferred P0 week 3 (WS10-P0-04, WS10-P0-05, WS10-P0-06, WS11-P0-02, WS00-P0-03) and started P1 with WS02-P1-01. P0-GATE-01 to P0-GATE-08 stay open.                                                                                                                                                                                                                                                                                                                                                                       |
| 2026-12-18 | P0-SPK-a1 passes on all six targets ([run](https://github.com/pasannissanka/personal-agent/actions/runs/50223333162), `spike/a1/README.md` on `spike/w1-host-runtime`). bun:sqlite ignores `setCustomSQLite` off macOS, so the store needs a `bun:ffi` SQLite binding (R1 is wider than macOS). Run ahead of WS00-P0-01, which is on hold; RSS budgets not yet frozen.                                                                                                                                                               |
| 2026-12-18 | P0-SPK-a2 passes on macOS, Windows, Linux with libsecret, and headless Docker via the file fallback ([run](https://github.com/pasannissanka/personal-agent/actions/runs/50224298539)). P0-SPK-a3 waits for a Raspberry Pi 4; the arm64 runner stand-in peaks at 41 MB.                                                                                                                                                                                                                                                               |
| 2026-12-18 | P0-SPK-b passes on Bun and Node, Linux and macOS: one turn with a tool call over a Unix socket, approval interrupt, resume in a new process ([run](https://github.com/pasannissanka/personal-agent/actions/runs/50227024964), `spike/b/README.md`). Tracing off shows no network use; a tracing-on control proves the capture (C-20). Recommends Bun for agentd (ADR-0005, via WS00-P0-02). Resume after a crash re-runs an approved tool: record tool runs by call ID in P1.                                                        |
| 2026-12-19 | WS01-P0-03 done ([#80](https://github.com/pasannissanka/personal-agent/pull/80)): data model v0, 7 traits, 11 core entities, `log-event`; every field carries `x-hn-data-class`.                                                                                                                                                                                                                                                                                                                                                     |
| 2026-12-21 | WS01-P0-04 done ([#82](https://github.com/pasannissanka/personal-agent/pull/82)): kernel IPC envelopes by direction, run-scope handle and capability manifest specs; status row corrected after merge.                                                                                                                                                                                                                                                                                                                               |
| 2026-12-21 | WS01-P0-05 done (two PRs): TS and Rust fixture conformance with `validateSpec`, `schema-compat` field diff stub, `spec-lint` in `pnpm specs:check` (data classes, fixture layout, reserved domains). Rust keeps 11 `KNOWN_TYPIFY_GAPS` (bounds typify drops).                                                                                                                                                                                                                                                                        |
| 2026-12-22 | WS11-P0-03 done ([#91](https://github.com/pasannissanka/personal-agent/pull/91)): every `repo-guard` subcommand fails on its fixture; `prompt-guard` and `pii-scan` are real checks. ADR-0032 is Proposed.                                                                                                                                                                                                                                                                                                                           |
| 2026-12-22 | WS11-P0-01 done: `@hn/testkit` `FakeClock`, seeded `createRng`/`ulid`, synthetic `PERSONAS` (C-28), `makeEntity`/`makeDataset` for the 11 core entities, validated against `@hn/spec-schema`; same seed gives byte-identical data.                                                                                                                                                                                                                                                                                                   |
| 2026-12-18 | WS01-P0-06 done ([#79](https://github.com/pasannissanka/personal-agent/pull/79)): C-14 `tool-name` grammar and `core-tool-name` (14 core tools) specs; `parseToolName` in `@hn/validate`.                                                                                                                                                                                                                                                                                                                                            |
| 2026-12-18 | WS01-P0-01 done ([#78](https://github.com/pasannissanka/personal-agent/pull/78)): `pnpm specs:gen` emits JSON Schema 2020-12 from `@hn/spec-schema`; first spec `data-class`.                                                                                                                                                                                                                                                                                                                                                        |
| 2026-12-18 | gh-bootstrap applied: 60 task-card issues created and Dependabot alerts on. Rulesets (`main` with `ci-ok` as the only required check, `release-tags`), secret scanning, push protection and private vulnerability reporting are refused while the repo is private on GitHub Free (HTTP 403/422/404); they apply with `gh-bootstrap --rulesets --apply` once the repo is public or on Pro. P0-GATE-04 waits on that.                                                                                                                  |
| 2026-12-18 | Open questions filed as issues #2 to #17 (`open-question`, owner `ws:nn`, decide-by milestone); decided ones closed with a link to the answers. OQ-07 decided: OpenAI-compatible endpoints through the host gateway, no AI SDK adapter. Open: OQ-01, OQ-04, OQ-08, OQ-12, OQ-13. Labels and milestones applied with `gh-bootstrap --only labels,milestones`; task issues and rulesets not yet (the tool cannot parse the workstream front matter).                                                                                   |
| 2026-12-18 | WS10-P0-01 done. Maintainer answered OQ-02 to OQ-16 except OQ-07, OQ-12 and OQ-13 ([answers](open-questions.md#maintainer-answers-2026-12-18)); Windows arm64 descoped to v1.1 (OQ-09); Windows sandbox gets a spike (OQ-08).                                                                                                                                                                                                                                                                                                        |
| 2026-12-18 | P0 week 1 marked partial: WS00-P0-01 and WS10-P0-02 on hold, WS10-P0-03 blocked on the Apple Developer account, Pi 4 run (a3) deferred. WS03-P0-01 review concerns folded into WS03 P1 cards.                                                                                                                                                                                                                                                                                                                                        |
| 2026-12-18 | P0-SPK-c passes on macOS 15 (Seatbelt) and Ubuntu 24.04 (bwrap + Landlock ABI 4) with an AppArmor userns profile: only the proxy socket is reachable ([run](https://github.com/pasannissanka/personal-agent/actions/runs/50228758562), `spike/c/README.md`). Ubuntu 24.04 as shipped blocks bwrap userns and a missing Landlock both refuse launch (C-07). sandbox-reviewer: CONCERNS, no BLOCK; P1 hn-jail lessons listed in the README (socketpair fd, seccomp, per-layer tests).                                                  |
| 2026-12-17 | Plan of record written by the council bootstrap. Open decisions: copyright holder, publisher type (see [open-questions.md](open-questions.md)).                                                                                                                                                                                                                                                                                                                                                                                      |

## Dogfood log (from M4)

| Day | Date | Brief on phone by 06:00 | Node asleep overnight | P0 bugs open |
| --- | ---- | ----------------------- | --------------------- | ------------ |
