# Workstreams

Status: plan of record, 2026-12-17 · Owner: WS00 · Scope: [roadmap.md](../plan/roadmap.md) · Order of work: [accelerated-plan.md](../plan/accelerated-plan.md) (before P2: [implementation-steps.md](../plan/implementation-steps.md)) · Gates: [phases.yml](../plan/phases.yml) · Live status: [STATUS.md](../plan/STATUS.md)

A workstream is a long-lived area of ownership that runs across phases. Each `WSnn-*.md` file has machine-readable front matter (ownership, dependencies, and task cards for the current rolling wave) and a short body (mission, deliverables by phase, constraints, ADRs, done-when, risks). `tools/gh-bootstrap` reads the front matter. Nothing else in the repo restates the task cards.

## Workstreams

The lead lens names the council viewpoint that frames the work. The required reviewers are subagents in `.claude/agents/`. Implementation is done by the main Claude Code session, one task card at a time. A task that touches a path owned by another workstream also needs that workstream's reviewers.

| WS                                                         | Mission                                                     | Owns (summary; front matter is authoritative)                                                        | Lead lens              | Required reviewers                                   |
| ---------------------------------------------------------- | ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ---------------------- | ---------------------------------------------------- |
| [WS00](WS00-program.md) Program & docs                     | One plan, one decision log, one status board; gate reviews  | `docs/` (except ops, security), root docs, `.claude/`, `templates/`                                  | Strategist, Chronicler | spec-steward                                         |
| [WS01](WS01-contracts.md) Contracts                        | One contract source, generated everywhere                   | `spec-schema`, `validate`, `config`, `specs/`, `crates/hn-specs`, codegen tools                      | Architect              | spec-steward, boundary-reviewer                      |
| [WS02](WS02-host-kernel.md) Host kernel                    | Trusted state, policy and dispatch in `hostd`               | `apps/host/src/{store,vault,registry,harness,scheduler,bundle,cli,platform}`, `log`                  | Architect              | boundary-reviewer, sandbox-reviewer, test-author     |
| [WS03](WS03-sandbox-egress.md) Sandbox & egress            | Nothing untrusted touches secrets or the network directly   | `crates/hn-jail`, host `launcher/` and `egress/`, boundary rules, `CONSTRAINTS.md`, `docs/security/` | Warden                 | sandbox-reviewer, boundary-reviewer                  |
| [WS04](WS04-harness-runtime.md) Harness runtime            | Agent loop, context, subagents, models in a jailed agentd   | `apps/agentd` (except `import/`), `harness-core`, `llm`, model routing                               | Oracle                 | boundary-reviewer, sandbox-reviewer, prompt-reviewer |
| [WS05](WS05-packs-engines.md) Packs & engines              | Packs, pack-architect, reference packs, solver              | `pack-format`, `packs/core`, `specs/fixtures/packs`, `crates/engined`                                | Oracle                 | prompt-reviewer, spec-steward, test-author           |
| [WS06](WS06-integrations.md) Integrations                  | Host as the only MCP client; connectors; quarantined reader | `apps/host/src/mcp`                                                                                  | Warden                 | sandbox-reviewer, boundary-reviewer, prompt-reviewer |
| [WS07](WS07-surfaces-ui.md) Surfaces & UI                  | Generated UI as signed data                                 | `spec-runtime`, `spec-renderer`, `ui-catalog`, `tokens`, `widgets`                                   | Craftsman              | spec-steward, test-author                            |
| [WS08](WS08-clients-device.md) Clients & device            | Android first, then iOS and web; device capabilities        | `apps/client`, `client-store`, `capabilities`                                                        | Craftsman              | boundary-reviewer, sandbox-reviewer, test-author     |
| [WS09](WS09-transport-relay.md) Transport & relay          | Blind, end-to-end encrypted node-to-device path             | `protocol`, `apps/relay`, host `transport/`                                                          | Warden                 | sandbox-reviewer, spec-steward, test-author          |
| [WS10](WS10-desktop-release-ops.md) Desktop, release & ops | Install, update, roll back, observe; CI                     | `apps/desktop`, host `update/`, `.github/`, root configs, `docs/ops/`, `tools/gh-bootstrap`          | Operator               | sandbox-reviewer, boundary-reviewer                  |
| [WS11](WS11-quality-harnesses.md) Quality harnesses        | Fakes, cassettes, probes, corpora, eval harness             | `testkit`, `e2e/`, eval harness, `tools/repo-guard`                                                  | Craftsman, Oracle      | test-author, prompt-reviewer                         |
| [WS12](WS12-skills-import.md) Skills import (v1.1)         | Outside skills in; never widen tools                        | `apps/agentd/src/import`                                                                             | Oracle, Warden         | sandbox-reviewer, prompt-reviewer, spec-steward      |

Each workstream writes its own tests. WS11 owns the infrastructure those tests run on, not the tests.

**WS03 gates WS04 and WS06.** After P1 exits, no agentd or connector work merges unjailed in CI: those PRs need the `jail` job green and a `sandbox-reviewer` pass ([WS03](WS03-sandbox-egress.md#merge-gate-for-ws04-and-ws06)).

## Workstream × phase matrix

Key deliverable per phase. **Bold** marks the lead workstream of a phase lane. `—` means no work in that phase.

| WS  | P0 Foundations                                           | P1 Host kernel                                               | P2 Desktop                                            | P3 Clients                              | P4 Agents                          | P5 Connectors                                 | P6 Hardening                       | P7 Skills (v1.1)         |
| --- | -------------------------------------------------------- | ------------------------------------------------------------ | ----------------------------------------------------- | --------------------------------------- | ---------------------------------- | --------------------------------------------- | ---------------------------------- | ------------------------ |
| 00  | day-1 decisions, spike record, gate review               | gate review, P2 cards                                        | gate review                                           | gate review                             | gate review, dogfood starts        | gate review                                   | 14-day dogfood, v1 exit            | v1.1 exit                |
| 01  | **spec v0, codegen, drift check**                        | IPC v1, registry envelope, validate, routing                 | local client contract                                 | `surface/1`                             | agent, pack, tool, hook specs      | `mcp_server` spec                             | schema 1.0 freeze                  | `Skill` spec             |
| 02  | spike a1–a3                                              | **store, event log, vault, registry, policy, dispatch, CLI** | boot sequence, rollback, CLI as client                | bundle builder, query compile           | **activation, CEL, RunState**      | token binding                                 | backups, Doctor                    | skill registry kind      |
| 03  | spike c, boundary rules                                  | **hn-jail Linux, launcher, egress, taint**                   | **macOS and Windows sandbox**                         | —                                       | taint across subagents             | stdio MCP under jail, egress audit            | release egress audit               | script sibling sandboxes |
| 04  | spike b                                                  | llm, agentd skeleton, loop v0                                | —                                                     | —                                       | **main agent, subagents, context** | MCP tool search                               | —                                  | progressive disclosure   |
| 05  | —                                                        | engined skeleton, pack-format (lane E)                       | CP-SAT over stdio                                     | day-planner pack, golden intents        | **pack-architect v1.0**            | work-todos pack                               | eval stability, packs reproduced   | —                        |
| 06  | —                                                        | node MCP server, MCP client                                  | —                                                     | —                                       | —                                  | **install cards, Google, quarantined reader** | —                                  | install-card reader      |
| 07  | —                                                        | tokens, 10 components (lane C)                               | 15 components                                         | **catalog, runtime, renderer**          | approval and diff cards            | connector install card                        | **5 widgets**                      | skill card               |
| 08  | —                                                        | —                                                            | —                                                     | **Android shell, outbox, pairing, web** | approval inbox                     | notification listener                         | **iOS, beta**                      | —                        |
| 09  | —                                                        | Noise IK vectors (lane D)                                    | rollout endpoint, local client server                 | **relay, push, QR**                     | —                                  | —                                             | relay hardening                    | —                        |
| 10  | **bootstrap, procurement, spike d, CI, release dry run** | `jail` CI job                                                | **tray, service, signed installers, updater, Docker** | EAS, Play track, OAuth verification     | —                                  | —                                             | **nightly matrix, staged rollout** | v1.1 release             |
| 11  | testkit, evals, repo-guard proof                         | FakeHost, cassettes, probes, `eval:record`                   | install smoke                                         | snapshots, Maestro                      | golden agent tests, live evals     | hostile MCP corpus, conformance               | E2E nightly                        | hostile-skill corpus     |
| 12  | —                                                        | —                                                            | —                                                     | —                                       | —                                  | —                                             | —                                  | **importers**            |

## Task cards

Task cards live in the `tasks:` list of each workstream's front matter. **One task = one PR = one agent session**: one primary package, a diff of 400 lines or fewer excluding generated files, tests included, `pnpm verify:fast` green.

### Front matter schema

Workstream level:

| Field        | Type           | Meaning                                                                                                                |
| ------------ | -------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `id`         | `WSnn`         | Must match the file name prefix                                                                                        |
| `title`      | string         | Workstream name                                                                                                        |
| `lead_lens`  | string         | Council viewpoint that frames the work                                                                                 |
| `reviewers`  | list           | Required reviewer subagents: `boundary-reviewer`, `sandbox-reviewer`, `spec-steward`, `test-author`, `prompt-reviewer` |
| `owns`       | list of globs  | Paths this workstream owns                                                                                             |
| `depends_on` | list of `WSnn` | Upstream workstreams                                                                                                   |
| `phases`     | list of `Pn`   | Phases with deliverables                                                                                               |
| `tasks`      | list           | Task cards for the current rolling wave (`[]` when none)                                                               |

Task level:

| Field         | Type             | Meaning                                                                                              |
| ------------- | ---------------- | ---------------------------------------------------------------------------------------------------- |
| `id`          | `WSnn-Pn-kk`     | Unique across all files; becomes the issue marker `<!-- hn-task: id -->`                             |
| `title`       | string           | Issue title is `[id] title`                                                                          |
| `phase`       | `Pn`             | Selects the GitHub milestone                                                                         |
| `depends_on`  | list of task IDs | Must be merged first                                                                                 |
| `paths`       | list of globs    | Allowlist: the session stays inside it (`spike/**` means the never-merged spike branch)              |
| `acceptance`  | list of strings  | Checks that define done; become issue checkboxes                                                     |
| `gate`        | `Pn-GATE-nn`     | The exit-gate check in `phases.yml` this task advances (lane tasks may advance a later phase's gate) |
| `size`        | `S` or `M`       | `L` is split before it starts                                                                        |
| `security`    | bool             | `true` requires `sandbox-reviewer` and a human review; merges one at a time                          |
| `labels`      | list (optional)  | Extra labels from `.github/labels.yml`; every `security: true` card carries `risk:security`          |
| `agent_ready` | bool (optional)  | Adds `agent:ready`; set at the gate review that releases the wave                                    |

Quote every string that contains `: `, `#`, braces or globs. The parser is the YAML subset in `tools/gh-bootstrap/src/yaml.ts`: no anchors, no multi-line flow lists.

## Rolling wave

- P0 and P1 are decomposed into task cards now. P2–P7 exist only as deliverables (`WSnn-Pn`) in each workstream body.
- In the final week of each phase, the WS00 gate review task (`WS00-Pn-*`) writes the next phase's task cards into front matter, so no task is written against a design a spike or gate can still change.
- Spikes can rewrite P1. `WS00-P0-03` refreshes every P1 card against the spike outcomes before P1 issues get `agent:ready`.
- A task card is never deleted once issued. A dropped card stays with `title` prefixed "Dropped:" and a note in the STATUS.md log.

## From card to issue

```sh
node tools/gh-bootstrap/src/main.ts --dry-run   # same as: pnpm gh:bootstrap
pnpm gh:bootstrap --apply                       # labels, milestones, issues (idempotent)
```

Each task becomes one issue: title `[WSnn-Pn-kk] title`, labels `type:task`, `ws:nn`, plus `labels` and `agent:ready` when set, milestone `Pn <phase title>`, body with the acceptance checkboxes and a link back to the card. Re-running creates only missing issues (matched by the hidden `hn-task` marker). Edits to a card after its issue exists are copied to the issue by hand.

## Working a task

1. Pick the first unblocked card of your lane ([accelerated-plan.md](../plan/accelerated-plan.md#lanes-for-three-sessions)).
2. `/workstream-task WSnn-Pn-kk` creates branch `wsNN/pN-kk-slug` and loads the card ([work-a-task guide](../guides/work-a-task.md)).
3. Stay inside `paths`. Meet every `acceptance` line. Update STATUS.md in the same PR.
4. `/verify`, then open the PR with the required reviewers' findings attached.

## Flow limits

- **WIP: at most 3 agent PRs open at once.** For a solo maintainer the reviewer is the bottleneck, not agent throughput.
- **`security: true` PRs merge one at a time**, each after its reviewer subagents and a human review, with the "Security review" block in the PR body completed (`repo-guard sensitive-paths`).
- `ci-ok` is the only required check; CI is the authority, hooks are convenience (ADR-0031).
