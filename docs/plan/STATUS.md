# Status

Current phase: P0 (in progress)
Current task: WS02-P0-02 (Pi 4 RSS pending)
Last gate review: none
Scope valves applied: none
Updated: 2026-12-18

Update this file in the same PR as the work it reports (definition of done). `/phase-status Pn` checks gates against evidence and edits this file. The SessionStart hook prints the first two lines.

## Phases

| Phase | Title                                   | Weeks | Milestone | Status                         | Gate review |
| ----- | --------------------------------------- | ----- | --------- | ------------------------------ | ----------- |
| P0    | Foundations + spike                     | 3     | M0        | in progress                    | —           |
| P1    | Host kernel + sandboxed harness runtime | 6     | M1        | not started (tasks decomposed) | —           |
| P2    | Desktop ship + service                  | 3     | M2        | not started                    | —           |
| P3    | Clients + surfaces                      | 6     | M3        | not started                    | —           |
| P4    | Runtime registry + agents               | 5     | M4        | not started                    | —           |
| P5    | Connectors                              | 4     | M5        | not started                    | —           |
| P6    | Hardening to v1                         | 4     | M6        | not started                    | —           |
| P7    | v1.1 skills import                      | 3     | M7        | not started                    | —           |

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

## P0 tasks

| Task       | Title                                                     | Status |
| ---------- | --------------------------------------------------------- | ------ |
| WS10-P0-01 | Day-1 bootstrap and GitHub setup                          | todo   |
| WS00-P0-01 | Day-1 decisions and ADR-0003 criteria freeze              | todo   |
| WS10-P0-02 | Procurement day-1 and week-1 items                        | todo   |
| WS02-P0-01 | P0-SPK-a1 SQLCipher + sqlite-vec in a compiled Bun binary | done   |
| WS02-P0-02 | P0-SPK-a2 keychain + P0-SPK-a3 Pi 4 memory                | in progress |
| WS04-P0-01 | P0-SPK-b Agents SDK on Bun and Node                       | done   |
| WS03-P0-01 | P0-SPK-c hn-jail feasibility                              | done   |
| WS10-P0-03 | P0-SPK-d notarize a Bun-compiled binary                   | todo   |
| WS00-P0-02 | Record spike outcomes in ADR-0003 and ADR-0005            | todo   |
| WS01-P0-01 | codegen: Zod to JSON Schema                               | todo   |
| WS01-P0-06 | Tool-name grammar and CoreToolName                        | todo   |
| WS01-P0-03 | spec-schema v0: data model and traits                     | todo   |
| WS01-P0-04 | spec-schema v0: IPC/kernel API and capability manifest    | todo   |
| WS01-P0-02 | typify into hn-specs                                      | todo   |
| WS01-P0-05 | spec-lint, schema-compat, conformance                     | todo   |
| WS03-P0-02 | Boundary rules live with failing fixtures                 | todo   |
| WS11-P0-01 | testkit skeleton                                          | todo   |
| WS11-P0-03 | repo-guard fixture proof                                  | todo   |
| WS10-P0-04 | Nightly six-target matrix                                 | todo   |
| WS10-P0-05 | Release dry run with provenance                           | todo   |
| WS10-P0-06 | Renovate, ops runbooks, updater key                       | todo   |
| WS11-P0-02 | evals skeleton                                            | todo   |
| WS00-P0-03 | P0 gate review                                            | todo   |

## Log

| Date       | Entry                                                                                                                                           |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-12-18 | P0-SPK-a1 passes on all six targets ([run](https://github.com/pasannissanka/personal-agent/actions/runs/50223333162), `spike/a1/README.md` on `spike/w1-host-runtime`). bun:sqlite ignores `setCustomSQLite` off macOS, so the store needs a `bun:ffi` SQLite binding (R1 is wider than macOS). Run ahead of WS00-P0-01, which is on hold; RSS budgets not yet frozen. |
| 2026-12-18 | P0-SPK-a2 passes on macOS, Windows, Linux with libsecret, and headless Docker via the file fallback ([run](https://github.com/pasannissanka/personal-agent/actions/runs/50224298539)). P0-SPK-a3 waits for a Raspberry Pi 4; the arm64 runner stand-in peaks at 41 MB. |
| 2026-12-18 | P0-SPK-b passes on Bun and Node, Linux and macOS: one turn with a tool call over a Unix socket, approval interrupt, resume in a new process ([run](https://github.com/pasannissanka/personal-agent/actions/runs/50227024964), `spike/b/README.md`). Tracing off shows no network use; a tracing-on control proves the capture (C-20). Recommends Bun for agentd (ADR-0005, via WS00-P0-02). Resume after a crash re-runs an approved tool: record tool runs by call ID in P1. |
| 2026-12-18 | P0-SPK-c passes on macOS 15 (Seatbelt) and Ubuntu 24.04 (bwrap + Landlock ABI 4) with an AppArmor userns profile: only the proxy socket is reachable ([run](https://github.com/pasannissanka/personal-agent/actions/runs/50228758562), `spike/c/README.md`). Ubuntu 24.04 as shipped blocks bwrap userns and a missing Landlock both refuse launch (C-07). sandbox-reviewer: CONCERNS, no BLOCK; P1 hn-jail lessons listed in the README (socketpair fd, seccomp, per-layer tests). |
| 2026-12-17 | Plan of record written by the council bootstrap. Open decisions: copyright holder, publisher type (see [open-questions.md](open-questions.md)). |

## Dogfood log (from M4)

| Day | Date | Brief on phone by 06:00 | Node asleep overnight | P0 bugs open |
| --- | ---- | ----------------------- | --------------------- | ------------ |
