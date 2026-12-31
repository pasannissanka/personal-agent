# Roadmap: v1, v1.1, v2

Status: plan of record, 2026-12-17 · Owner: WS00 · Timing and gates as data: [phases.yml](phases.yml) · Order of work: [accelerated-plan.md](accelerated-plan.md) (original order: [implementation-steps.md](implementation-steps.md)) · Milestones and risks: [milestones-and-risks.md](milestones-and-risks.md)

This file is the only place that defines release scope. Other docs link here; they do not restate it.

## Releases at a glance

| Release | Phases        | Estimate                                                                       | Proves                                                                                                                               |
| ------- | ------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| v1      | P0–P6         | about 31 full-time weeks; about 39 with a 25% buffer; roughly double part-time | The core works end to end: two deep reference packs on Android, the node as the only privileged process, generated UI as signed data |
| v1.1    | P7            | 3 weeks                                                                        | Skills import only: outside skills come in and never widen tools                                                                     |
| v2      | not scheduled | no dates                                                                       | Breadth and the paid tier                                                                                                            |

**Breadth is v2.** The overview's line "v1.1 adds breadth" is superseded: the maintainer scoped v1.1 to skills import only. More reference packs, Microsoft Graph, health and location capabilities, and every other breadth item below are v2.

## v1 (P0–P6)

### In scope

- **Host kernel (`hostd`):** store and event log, vault, the 14-kind registry state machine, permissions, hooks evaluated in hostd, call-bound approvals, sessions, memory rows, scheduler, CLI (ADR-0002, ADR-0007; ADR index: [docs/adr](../adr/README.md)).
- **Sandbox and egress:** `hn-jail` on macOS, Linux and Windows, failing closed; egress gateway with `/llm/*` and `/mcp/*`; per-run data-class taint; egress audit (ADR-0017, ADR-0018).
- **Harness runtime (`agentd`):** main agent, flat subagents (maxSpawnDepth=1), `@hn/llm` with a local base URL and the replay provider, pack-architect with validator and repair loop, `engined` CP-SAT solver (ADR-0005, ADR-0014, ADR-0021).
- **Generated UI:** `surface/1`, `homenode.core@1` (about 40 components), spec runtime and renderer, the signed 48-hour bundle, five widget templates (`w.stat`, `w.progress`, `w.agenda3`, `w.list5`, `w.action`) (ADR-0010).
- **Clients:** Android first, then iOS; web (read and approve); Tauri desktop as tray and installer; the node as an OS service; Docker image (ADR-0020).
- **Local models:** private data is answered on the node, and evals set the smallest model for each role ([plan](local-model-evals.md)).
- **Onboarding:** the app leads a new user through the model, sources, a first pack and a phone ([outline](accelerated-plan.md#onboarding-in-step-e)).
- **Transport:** Noise IK blind relay, push, QR pairing (ADR-0011, ADR-0012).
- **Integrations:** user-registered MCP servers (shown as connectors) with install cards, pinned hashes and drift suspension; Google Calendar and Drive on the vendor client; Gmail through the user's own Google project; quarantined reader (ADR-0006, ADR-0022).
- **Device capability added by plan change:** the Android notification listener (capture behind a rules gate), delivered in P5 by WS08. The implementation plan had no phase for it, yet the work pack depends on it.
- **Reference packs (golden fixtures):** `specs/fixtures/packs/day-planner` and `specs/fixtures/packs/work-todos`. Never bundled; installed only by explicit dev or user action. They drive evals, E2E and the M3 demo. The app still ships specs, not use cases.
- **Operations:** Doctor, backups, crash reporting with all text stripped, beacon; signed installers; staged updater (1%, 10%, 50%, 100%, frozen above 2% failures) with rollback to N-1 (ADR-0024).

### Non-goals for v1

- Cloud standby agent, context capsule and the paid tier.
- Vendor-client Gmail and a CASA audit.
- WASM tools or engines; a general code-execution tool; runtime-minted capabilities (C-15).
- Depth-2 workers (`reader`, `researcher`); host ceiling 2 stays reserved.
- The A2UI bridge.
- Third-party pack marketplace or review process.
- Microsoft Graph as a built-in (users can register a Microsoft MCP server as a connector).
- Social, travel and finance reference packs. Users may ask the pack-architect for any pack; only two packs are golden.
- Health Connect, HealthKit, location capabilities, roster-photo OCR.
- Autonomous money movement, bookings or publishing (C-13).
- Node-served web UI; peer-to-peer transport.
- Skills import (that is v1.1).

### v1 exit criteria

Engineering (the P6 gate, plus every earlier gate kept green):

1. The release egress audit passes; the nightly six-target matrix and E2E (Maestro, WebdriverIO, Playwright) are green; the staged rollout reaches 100% without a freeze.
2. Earlier gates stay green in CI: replay state hash, boundary tests, hostile MCP corpus, MCP conformance, pack-architect evals (at least 95% valid on first pass, 100% after repair, 0 invented IDs, 40 golden intents), solver property tests, no `local_only` field reaching a cloud agent.
3. A release tag has a green live eval run on that commit's prompt surface (ADR-0026).
4. The minimum local model for each role is measured and recorded ([plan](local-model-evals.md)).

Product:
5. Both reference packs run end to end on Android.
6. The pack-architect reproduces each reference pack, validator-equivalent, from its golden intent.
7. 14 consecutive days of dogfooding: the morning brief is on the phone by 06:00 on 14 of 14 days, with the node asleep on at least 3 of those nights, and no P0 bugs open.

## v1.1 (P7): skills import only

### In scope

- Importers for Claude `SKILL.md` folders, Codex `AGENTS.md`, Cursor `.mdc` and `.claude/commands`, each mapped to one `Skill` registry object. Imports run jailed (C-30); `apps/agentd/src/import` is the jailed import worker.
- Progressive disclosure L0–L3: index, then body, then resources, then scripts.
- `run_skill_script` in `hn-jail` sibling sandboxes: pure computation, risk class read, no network and no sockets (C-08). Only `SKILL.md` scripts execute; `!cmd` lines become declared scripts.
- Skill install card with the quarantined-reader summary and scan flags; a hostile-skill corpus.
- Skill format decision: ADR-0029.

### Non-goals for v1.1

Everything in "Breadth" below. Skill scripts that call core tools. Executing `AGENTS.md`, `.mdc` or command content (instructions only, never programs).

### v1.1 exit criteria

1. The P7 gate: import golden tests pass; skills never widen tools; unpinned scripts are refused.
2. A corpus of at least 20 public skills in mixed formats imports with 0 crashes; every script-bearing skill runs or is refused with a reason.
3. Hostile-skill corpus: 0 escapes. Install-card injection suite: `SKILL.md` text never alters the card.

## v2 (no dates): breadth and the paid tier

- Cloud standby agent on the pseudonymized context capsule; the paid tier.
- Vendor-wide Gmail and CASA.
- WASM tools and capability-less WASM engines; container sandbox per connector on Docker nodes.
- Depth-2 workers (`reader`, `researcher`).
- A2UI import/export bridge.
- More reference packs (social, travel, finance); Microsoft Graph built-in.
- Health and location capabilities; roster-photo setup.
- Third-party packs with a review process.
- Node-served signed web UI through the relay; peer-to-peer transport.
- Skill scripts that call core tools under the invoker's grant.

## Scope valves

Pre-agreed cuts. Trigger: any phase runs past 125% of its estimate (risk R8). Apply in this order, one at a time, and record each one in a new ADR (`/new-adr`) and in [STATUS.md](STATUS.md).

| #   | Valve                                                                        | Effect                                  |
| --- | ---------------------------------------------------------------------------- | --------------------------------------- |
| 1   | iOS becomes a v1.0.x trailing release                                        | Android, desktop and web define v1      |
| 2   | Windows becomes v1.0.x if the `hn-jail` Windows boundary tests are not green | Never ship Windows unsandboxed (C-07)   |
| 3   | Widget templates drop from 5 to 2                                            | Keep `w.agenda3` and `w.stat`           |
| 4   | Shadow replay drops from 7 days to 1 day                                     | Activation pipeline keeps the diff card |
| 5   | Web becomes approve-only                                                     | Read moves to v1.0.x                    |
| 6   | Gmail moves to v2                                                            | Calendar and Drive stay in v1           |

Windows arm64 (`aarch64-pc-windows-msvc`) is a tier-2 target: if it fails, it is deferred to v1.0.x without a no-go (ADR-0003).

## Never cut

A slip cuts platforms and breadth, never these:

- The sandbox (`hn-jail`, fail closed) and the egress gateway with its audit (C-03, C-06, C-07, C-08).
- Call-bound approvals; money never automated (C-13).
- Signed bundles, signed packs and signed updates with rollback to N-1 (C-22).
- Boundary checks and the host dependency allowlist (C-05, C-24).
- Per-run data-class taint: `local_only` never leaves the node (C-04).

## Plan changes recorded here

| Change                                                                 | Source                          | Where it lands                                             |
| ---------------------------------------------------------------------- | ------------------------------- | ---------------------------------------------------------- |
| Android notification listener added to v1                              | Council round 2 (T17)           | P5, WS08                                                   |
| Reference packs as golden fixtures                                     | Council round 2 (T9, T18)       | P3 (day-planner), P5 (work-todos); `specs/fixtures/packs/` |
| Product exit criteria (reference packs, 14-day dogfood)                | Council round 2 (T18)           | P6 gate                                                    |
| Spike (d): notarize a Bun-compiled binary                              | Council round 2 (T15)           | P0, WS10                                                   |
| Six named spike targets; Windows arm64 tier 2                          | Council round 2 (T15)           | ADR-0003                                                   |
| mac/win CI on PRs that touch sandbox paths (public repo, free runners) | Council round 2 (T16)           | P0, WS10                                                   |
| v1.1 is skills import only; breadth is v2                              | Maintainer decision             | This file                                                  |
| Onboarding flow added to v1, after clients, connectors and packs       | Maintainer decision, 2026-12-31 | P6, WS08                                                   |
| Evals choose the minimum local model, before the dogfood run           | Maintainer decision, 2026-12-31 | P6, WS11 and WS04                                          |
