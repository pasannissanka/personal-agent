# Implementation steps

> **Reference only since 2026-12-26.** [accelerated-plan.md](accelerated-plan.md) sets the order of work after P1. The phases, deliverables and gates below still say what belongs together; their weeks and order no longer apply.

Status: P0 not started · Owner: WS00 · Scope: [roadmap.md](roadmap.md) · Gates and weeks as data: [phases.yml](phases.yml) · Task cards: `tasks:` front matter in [docs/workstreams](../workstreams/README.md) · Live status: [STATUS.md](STATUS.md)

IDs: task `WSnn-Pn-kk` (one PR) · deliverable `WSnn-Pn` (one workstream's output in one phase) · spike `P0-SPK-a1|a2|a3|b|c|d` · gate check `Pn-GATE-nn` · milestone `M0`–`M7`. Weeks are cumulative full-time weeks (part-time roughly doubles them). Steps inside a phase are listed in dependency order; "target week" inside a phase is a sequencing aid, not an estimate.

## Working rules

- **Rolling wave.** P0 and P1 are decomposed into task cards now. P2–P7 are written at deliverable level. Each next phase is decomposed during the final week of the current one (`WS00-Pn-*` review task), so tasks are never written against a design that a spike or gate can still change.
- **One task = one PR = one agent session.** One primary package, a diff of 400 lines or fewer excluding generated files, tests included, `pnpm verify:fast` green. Size S or M; an L is split before it starts.
- **WIP limit.** At most 3 agent PRs open at once. PRs with `security: true` merge one at a time, after the required reviewer subagents and a human review. For a solo maintainer the reviewer is the bottleneck, not agent throughput.
- **Start a task** with `/workstream-task WSnn-Pn-kk`; finish with `/verify`; check a gate with `/phase-status Pn` (see `.claude/skills/`, [work-a-task guide](../guides/work-a-task.md)).
- **Scope valves** apply in the order in [roadmap.md](roadmap.md#scope-valves) when a phase passes 125% of its estimate. Never-cut items stay.

## Critical path (to M4)

`P0-SPK-a1` → store and event log (`WS02-P1-02`, `WS02-P1-03`) → registry and approvals (`WS02-P1-05`, `WS02-P1-08`, `WS02-P1-09`) → node MCP server and egress gateway (`WS06-P1-01`, `WS03-P1-05`) → agentd skeleton under hn-jail (`WS03-P1-04`, `WS04-P1-02`) → bundle and protocol (`WS02-P3`, `WS09-P3`) → relay and Android pairing (`WS09-P3`, `WS08-P3`) → main agent and pack-architect (`WS04-P4`, `WS05-P4`).

Long-lead items run beside it from week 1, because their lead times exceed P0: signing and publisher setup (`WS10-P0-02`), Play testing track (by P3), Google OAuth brand and sensitive-scope verification (started in P3, needed in P5).

## Parallel lanes

Lanes protect the buffer; they do not shorten the estimate.

| Lane | Work                                   | Phases | Workstream |
| ---- | -------------------------------------- | ------ | ---------- |
| A    | Host kernel (critical)                 | P0–P4  | WS02       |
| B    | hn-jail in Rust                        | P0–P2  | WS03       |
| C    | UI catalog and tokens against fixtures | P1–P3  | WS07       |
| D    | Noise and protocol vectors             | P1–P3  | WS09       |
| E    | engined CP-SAT                         | P1–P2  | WS05       |
| F    | Release and CI                         | P0–P2  | WS10       |

---

## P0 Foundations + spike (3 weeks; weeks 1–3)

**Goal:** a repo where `pnpm verify` is the definition of done, the contract pipeline is live, every guard is proven to fire, and the host-runtime question is answered with evidence before any host code exists.

### Week 1: bootstrap and spike

Day 1

1. `WS10-P0-01` `git init` with the council output; `mise install`; `pnpm install`; `pnpm verify` green on the stubs; push to the public repo; `pnpm gh:bootstrap --rulesets` (labels, milestones from `phases.yml`, P0 and P1 issues, `ci-ok` required).
2. `WS00-P0-01` Day-1 decisions: copyright holder; file [open questions](open-questions.md) as issues; freeze the ADR-0003 go/no-go table, the six targets and the RSS budgets **before any spike code exists**.
3. `WS10-P0-02` Procurement day-1 items: publisher type (individual or company), name and trademark check, domain and DNS, `security@` address, privacy-policy URL, Apple Developer Program, Windows signing route, Microsoft Store account; GitHub organisation with hardware-key 2FA in week 1.

Days 2–4: spike code lives on branch `spike/w1-host-runtime`, is **never merged**, and runs on all targets through a `workflow_dispatch` job. Each item reports pass/fail, a number and the CI run URL.

4. `WS02-P0-01` **P0-SPK-a1** SQLCipher + sqlite-vec + FTS5 + KNN in a `bun build --compile` binary, 10k rows, all six targets (`aarch64-apple-darwin`, `x86_64-apple-darwin`, `x86_64-pc-windows-msvc`, `aarch64-pc-windows-msvc` tier 2, `x86_64-unknown-linux-gnu`, `aarch64-unknown-linux-gnu`).
5. `WS02-P0-02` **P0-SPK-a2** keychain round trip (macOS, Windows, Linux with libsecret, headless Linux/Docker fallback) and **P0-SPK-a3** Raspberry Pi 4 (4 GB) RSS against the day-1 budgets.
6. `WS04-P0-01` **P0-SPK-b** `@openai/agents` on Bun and on Node: one turn with a tool call against llama-server over a Unix socket, tracing export off, `RunState` serialised at an approval interrupt and resumed.
7. `WS03-P0-01` **P0-SPK-c** hn-jail feasibility: minimal Seatbelt and bwrap+Landlock profiles; the child cannot read `~/.ssh` or open any socket but the proxy's.
8. `WS10-P0-03` **P0-SPK-d** `codesign --options runtime` plus notarytool on a Bun-compiled binary with the JIT entitlement. A failure here means P2 fails.

Day 5
9. `WS00-P0-02` Record outcomes: evidence table into ADR-0003, then flip it. **Go:** Accepted. **No-go:** Rejected, plus a new Accepted ADR "Host in Rust behind the same IPC", and re-baseline milestones with `gh:bootstrap` (R1). **Partial:** Accepted with a recorded target drop, signed off by the maintainer. Spike b's runtime goes into ADR-0005 (`WS04-P0-01`).

### Week 2: specs and boundaries

10. `WS01-P0-01` codegen: Zod 4 → JSON Schema 2020-12 in `specs/dist` (ADR-0009).
11. `WS01-P0-06` tool-name grammar and `CoreToolName` enum (C-14).
12. `WS01-P0-03` spec-schema v0: personal data model and traits, a data class on every field.
13. `WS01-P0-04` spec-schema v0: IPC/kernel API and capability manifest.
14. `WS01-P0-02` typify into committed `crates/hn-specs/src/generated`.
15. `WS01-P0-05` spec-lint, schema-compat stub, TS and Rust conformance over valid/invalid fixtures; `pnpm specs:check` complete.
16. `WS03-P0-02` boundary rules live: every C-NN dependency-cruiser rule and Biome restricted import has a failing fixture.
17. `WS11-P0-01` testkit skeleton (FakeClock, seeded factories, synthetic personas).
18. `WS11-P0-03` every `repo-guard` subcommand proven on its fixture.

### Week 3: CI hardening and dry-run release

19. `WS10-P0-04` nightly six-target matrix green on the stubs; failures update one `nightly-failure` issue.
20. `WS10-P0-05` `release.yml` dry run: unsigned artifacts with build provenance; signing jobs disabled until certificates arrive.
21. `WS10-P0-06` Renovate onboarded; `docs/ops/` runbooks drafted; Tauri updater key generated offline with its backups recorded.
22. `WS11-P0-02` evals skeleton: `pnpm eval:replay` runs keyless with empty suites (ADR-0026).
23. `WS00-P0-03` gate review with `/phase-status P0`; refresh P1 cards against the spike outcome; P1 issues get `agent:ready`.

**Exit gate:** `P0-GATE-01`…`P0-GATE-08` ([phases.yml](phases.yml)). The plan's gate: spike go/no-go recorded in an ADR; generated-file drift check green.
**Demo (M0, week 3):** the spike matrix, and ADR-0003 showing the decision.

---

## P1 Host kernel + sandboxed harness runtime (6 weeks; weeks 4–9)

**Goal:** `hostd` holds the only database handle, secrets and network path; `agentd` runs jailed and tokenless and reaches the world only through the host socket; the event log replays to the same hash.

### Ordered steps

| Target week | Lane A: host kernel (WS02, WS01, WS06)                                                                                                                    | Lane B: sandbox and egress (WS03)                                          | Runtime, quality, CI (WS04, WS11, WS10)                                                                                         |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| 4           | `WS02-P1-01` @hn/log + `Redacted<T>`; `WS02-P1-02` store open, platform port, migrations; `WS01-P1-01` IPC v1 + cassettes; `WS01-P1-02` registry envelope | `WS03-P1-01` jail profiles as data                                         | `WS04-P1-01` @hn/llm + ReplayProvider; `WS01-P1-04` ModelRouting schema                                                         |
| 5           | `WS02-P1-03` event log, projectors, state hash; `WS02-P1-04` vault; `WS01-P1-03` @hn/validate v0                                                          | `WS03-P1-02` Linux backend, fail closed                                    | `WS11-P1-01` FakeHost + contract cassettes; `WS11-P1-02` boundary probe harness; `WS10-P1-01` `jail` CI job                     |
| 6           | `WS02-P1-05` registry state machine; `WS02-P1-06` permissions; `WS02-P1-07` hooks                                                                         | `WS03-P1-04` launcher, per-child sockets                                   |                                                                                                                                 |
| 7           | `WS02-P1-08` approvals; `WS02-P1-09` dispatch + run-scope handles; `WS06-P1-01` node MCP server                                                           | `WS03-P1-05` egress gateway + audit log; `WS01-P1-05` model calls over IPC | `WS04-P1-02` agentd skeleton (jailed, tracing off)                                                                              |
| 8           | `WS02-P1-10` sessions + memory rows; `WS02-P1-11` scheduler; `WS06-P1-02` host MCP client; `WS01-P1-06` agent definition over IPC                         | `WS03-P1-06` per-run taint                                                 | `WS04-P1-03` harness-core loop v0                                                                                               |
| 9           | `WS02-P1-12` CLI (`hn ask`, `hn replay`)                                                                                                                  | `WS03-P1-07` boundary suite                                                | `WS11-P1-03` `eval:record` flow; `WS11-P1-04` `eval:record` through the real hostd; `WS00-P1-01` gate review + P2 decomposition |

Lanes C, D, E start in P1 and advance later gates: `WS07-P1-01` tokens and first 10 catalog entries (advances `P3-GATE-02`), `WS09-P1-01` Noise IK vectors (advances `P3-GATE-01`), `WS05-P1-01` engined skeleton (advances `P4-GATE-02`), `WS05-P1-02` pack-format codec and core pack compiled to registry JSON (advances `P4-GATE-04`).

Notes

- Hooks in P1 dispatch lifecycle events with built-in rules only. CEL pack rules arrive in P4 after ADR-0028 is decided.
- After P1 exits, no agentd or connector work merges unjailed in CI (WS03 gates WS04 and WS06).
- If spike b chose Node for agentd, only `WS04-P1-*` acceptance commands change; the host is unaffected (R2).

**Exit gate:** `P1-GATE-01`…`P1-GATE-07`. The plan's gate: replay gives a deterministic state hash; agentd can't reach the database, keychain or other sockets.
**Demo (M1, week 9):** `hn ask "gym is at 15:30 on weekdays"` goes from the jailed agentd through `/llm` to the node MCP server and the event log; the replay hash is stable; agentd fails to open the database.

---

## P2 Desktop ship + service (3 weeks; weeks 10–12)

**Goal:** the node installs signed, runs as an OS service independent of the tray, and updates or rolls back safely.

Ordered deliverables

1. `WS02-P2` boot sequence: snapshot, expand-only migrations, self-test, then commit or roll back to N-1.
2. `WS10-P2` Tauri tray (every action also a menu item), keychain and socket bridge; OS service (launchd, systemd, Windows Service); `apps/desktop/src-tauri` joins the Cargo workspace; signed and notarized installers with the atomic bundle; updater 2.12.0 or later with `requireSignedVersion`; Docker image with a non-root user.
3. `WS09-P2` update-rollout endpoint in the relay Worker (cohorts 1%, 10%, 50%, 100%; freeze above 2% failures).
4. `WS03-P2` macOS backend in hn-jail (`WS03-P1-03`, moved from P1; it keeps its ID) with its boundary tests, before the signed macOS install ships; Windows backend with an AppContainer in hn-jail (ADR-0052, proposed); boundary tests on Windows.
5. `WS11-P2` install-smoke on three OSes and Docker.
6. Lanes: `WS05-P2` CP-SAT over stdio; `WS07-P2` 15 more catalog components.
7. `WS00` gate review; decompose P3.

**Exit gate:** `P2-GATE-01`…`P2-GATE-06`. The plan's gate: install smoke tests on three OSes and Docker; a forced rollback restores the previous version.
**Demo (M2, week 12):** signed macOS install; quitting the tray leaves the node running; a forced bad update rolls back to N-1.

---

## P3 Clients + surfaces (6 weeks; weeks 13–18)

**Goal:** the core value loop is visible before LLM quality is proven: my data, then a plan, then a phone screen at 06:00 while the node sleeps.

Ordered deliverables

1. `WS01-P3` `surface/1` schema (A2UI-shaped, intents only, no code).
2. `WS07-P3` `homenode.core@1` catalog (about 40 components), tokens, `spec-runtime` (lint, compile-down, resolver, functions, overlays), `spec-renderer` with fallbacks; Expo dependencies arrive (`create-expo-app` in place, ADR-0027 jest-expo).
3. `WS02-P3` bundle builder (per-device signed 48-hour bundle; slices of 500 rows max; aggregates with `asOf`) and query compile.
4. `WS09-P3` Noise IK relay, push, QR pairing; relay availability target set.
5. `WS08-P3` Android shell (fixed tabs of 5 max, `/p/[pack]/[surface]`), outbox, pairing; web read and approve.
6. `WS05-P3` `specs/fixtures/packs/day-planner` reference pack; golden intents (40) and routing cases authored before the P4 features.
7. `WS10-P3` EAS builds; Play internal or closed track opened as soon as the Android shell runs; Google OAuth brand verification started.
8. `WS11-P3` renderer snapshots and AA contrast in CI; Maestro flows nightly.
9. `WS00` gate review; decompose P4.

**Exit gate:** `P3-GATE-01`…`P3-GATE-04`. The plan's gate: Android round trip (pair, render offline, log, sync, new bundle replaces the overlay).
**Demo (M3, week 18):** first morning brief from the hand-written day-planner pack (data from ICS or manual entry; the real calendar comes at M5).

---

## P4 Runtime registry + agents (5 weeks; weeks 19–23)

**Goal:** agents build the use case: the pack-architect drafts a pack the user approves, and the main agent runs it.

Ordered deliverables

1. ADR-0028 (pack logic expression language) decided before work starts.
2. `WS01-P4` agent, pack, tool, hook and remaining registry kind specs.
3. `WS02-P4` activation pipeline (shadow replay over 7 days, capability-diff card, probation, quarantine on validation failure); CEL pack rules in hostd; `RunState` pause and resume persisted by the host.
4. `WS04-P4` main agent with `run_subagent` and flat subagents; `AgentDefinition` compiler; context assembly L0–L4 with clearance filtering; compaction.
5. `WS03-P4` per-run taint across subagent runs; `/llm` proxy backstop test.
6. `WS05-P4` pack-architect prompt v1.0 with validator and repair loop (2 passes max); `engined` CP-SAT behind `solve`.
7. `WS07-P4` approval and capability-diff cards; `WS08-P4` approval inbox.
8. `WS11-P4` golden agent tests on replay; live evals nightly (never merge-blocking).
9. `WS00` gate review; decompose P5. Dogfooding starts at M4.

**Exit gate:** `P4-GATE-01`…`P4-GATE-05`. The plan's gate: pack-architect evals pass; solver property tests pass; no local-only field reaches a cloud agent.
**Demo (M4, week 23):** "plan my days around my shifts" produces a pack-architect draft, an approval card on the phone, then the M3 brief.

---

## P5 Connectors (4 weeks; weeks 24–27)

**Goal:** real data in without widening trust: connectors are host-only, pinned and audited; untrusted text is read only by the quarantined reader.

Ordered deliverables

1. `WS01-P5` `mcp_server` spec and capability manifest v1.
2. `WS06-P5` install cards (pinned hash, capability manifest, risk per tool), drift suspension; Google Calendar and Drive on the vendor client; Gmail through the user's own Google project; quarantined reader (local model, JSON grammar, no tools).
3. `WS02-P5` tokens bound to their server (RFC 8707) and attached only by the gateway.
4. `WS03-P5` stdio MCP servers under hn-jail; egress audit with canary corpus.
5. `WS04-P5` MCP tool search for agents.
6. `WS08-P5` Android notification listener capability behind a rules gate (plan change, T17).
7. `WS05-P5` `specs/fixtures/packs/work-todos` reference pack.
8. `WS07-P5` connector install card; `WS11-P5` hostile MCP corpus and MCP conformance.
9. `WS00` gate review; decompose P6.

**Exit gate:** `P5-GATE-01`…`P5-GATE-05`. The plan's gate: hostile MCP corpus and MCP conformance pass; egress audit finds no email text.
**Demo (M5, week 27):** Google Calendar sync, Gmail read locally through the quarantined reader, work to-dos from notifications; egress audit clean.

---

## P6 Hardening to v1 (4 weeks; weeks 28–31)

**Goal:** release v1 against the engineering and product exit criteria in [roadmap.md](roadmap.md#v1-exit-criteria).

Ordered deliverables

1. `WS02-P6` backups and Doctor checks; `WS01-P6` schema 1.0 freeze.
2. `WS08-P6` iOS app, app-review notes, beta; `WS07-P6` the five widget templates.
3. `WS10-P6` nightly six-target matrix, staged rollout, crash reporting with all text stripped, beacon.
4. `WS03-P6` release egress audit; `WS09-P6` relay hardening.
5. `WS05-P6` eval stability; reference packs reproduced by the pack-architect.
6. `WS11-P6` E2E nightly (Maestro, WebdriverIO, Playwright).
7. 14-day dogfood run logged in STATUS.md; `WS00` gate review; decompose P7.

**Exit gate:** `P6-GATE-01`…`P6-GATE-07`. The plan's gate: release egress audit passes; nightly six-target matrix and E2E green; staged rollout reaches 100%.
**Demo (M6, week 31):** v1 beta at 100% rollout; 14-day dogfood complete.

---

## P7 v1.1 skills import (3 weeks; weeks 32–34)

**Goal:** outside skills come in as one `Skill` object and never widen tools.

Ordered deliverables

1. ADR-0029 skill import format confirmed; `WS01-P7` skill spec.
2. `WS12-P7` importers (`SKILL.md`, `AGENTS.md`, Cursor `.mdc`, `.claude/commands`) running jailed in `apps/agentd/src/import`.
3. `WS02-P7` skill registry kind and activation; `WS03-P7` sibling sandboxes for `run_skill_script` (no network, no sockets).
4. `WS04-P7` progressive disclosure L0–L3; skill-selection evals.
5. `WS06-P7` install-card reader summary and scan flags; `WS07-P7` skill card.
6. `WS11-P7` hostile-skill corpus, install-card injection suite, 20-skill public corpus.
7. `WS10-P7` v1.1 release.

**Exit gate:** `P7-GATE-01`…`P7-GATE-05`. The plan's gate: import golden tests pass; skills never widen tools; unpinned scripts refused.
**Demo (M7, week 34):** import a Claude `SKILL.md` with a script and run it jailed; a hostile skill is refused.
