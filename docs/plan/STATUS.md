# Status

Current phase: P0 (not started)
Current task: none (next: WS10-P0-01)
Last gate review: none
Scope valves applied: none
Updated: 2026-12-17

Update this file in the same PR as the work it reports (definition of done). `/phase-status Pn` checks gates against evidence and edits this file. The SessionStart hook prints the first two lines.

## Phases

| Phase | Title                                   | Weeks | Milestone | Status                         | Gate review |
| ----- | --------------------------------------- | ----- | --------- | ------------------------------ | ----------- |
| P0    | Foundations + spike                     | 3     | M0        | not started                    | —           |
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
| WS02-P0-01 | P0-SPK-a1 SQLCipher + sqlite-vec in a compiled Bun binary | todo   |
| WS02-P0-02 | P0-SPK-a2 keychain + P0-SPK-a3 Pi 4 memory                | todo   |
| WS04-P0-01 | P0-SPK-b Agents SDK on Bun and Node                       | todo   |
| WS03-P0-01 | P0-SPK-c hn-jail feasibility                              | todo   |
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
| 2026-12-17 | Plan of record written by the council bootstrap. Open decisions: copyright holder, publisher type (see [open-questions.md](open-questions.md)). |

## Dogfood log (from M4)

| Day | Date | Brief on phone by 06:00 | Node asleep overnight | P0 bugs open |
| --- | ---- | ----------------------- | --------------------- | ------------ |
