# AGENTS.md — Home Node

Canonical instructions for every coding agent (Claude Code, Codex, Cursor) and for humans. Package rules live in each
package's `AGENTS.md` (≤40 lines). Claude-only notes: [CLAUDE.md](CLAUDE.md).

## What this is

A self-hosted personal agent node. `hostd` is the only privileged process (DB, vault, tokens, egress); `agentd` and every
other untrusted child run under `hn-jail`; clients reach the node through a blind relay. Status: pre-alpha, phase 0,
runnable stubs ([docs/plan/STATUS.md](docs/plan/STATUS.md)). Apache-2.0, public, DCO sign-off ([ADR-0030](docs/adr/README.md#adr-0030)).

## Repo map

| Path                                                                           | What                                                                               | Zone         |
| ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------- | ------------ |
| `apps/host`                                                                    | hostd: harness kernel, store, vault, registry, egress, launcher, MCP client/server | trusted-host |
| `apps/agentd`                                                                  | harness runtime (jailed); `src/import` = v1.1 skill import worker                  | runtime      |
| `apps/client`, `apps/desktop`                                                  | Expo client (from P3), Tauri tray (from P2)                                        | client       |
| `apps/relay`                                                                   | blind relay                                                                        | edge         |
| `packages/{spec-schema,validate,protocol,spec-runtime,log}`                    | contracts, validator, wire protocol, spec runtime, logger                          | shared       |
| `packages/{harness-core,llm,pack-format}`                                      | runtime loop, model access, pack codec                                             | runtime      |
| `packages/{spec-renderer,ui-catalog,tokens,widgets,client-store,capabilities}` | client libraries                                                                   | client       |
| `packages/{testkit,config}`                                                    | fakes and factories; tsconfig and vitest presets                                   | dev          |
| `crates/{hn-jail,engined,hn-specs}`                                            | OS sandbox, solver, generated Rust types                                           | Rust         |
| `specs/`                                                                       | generated JSON Schema (`dist/`), fixtures, migrations                              | data         |
| `packs/core`                                                                   | the core pack: the only home of prompts                                            | data         |
| `tools/repo-guard`                                                             | every repository check (hooks, lefthook and CI call it)                            | dev          |
| `tools/{codegen,spec-lint,schema-compat,egress-audit,gh-bootstrap}`            | contract pipeline and repo tooling                                                 | dev          |
| `evals/`, `e2e/`                                                               | eval suites and cassettes; end-to-end (from P3)                                    | dev          |
| `templates/{package,crate}`                                                    | the scaffold every new package copies                                              | —            |

Zones, allowed imports and the package table: [docs/architecture/12-repo-and-boundaries.md](docs/architecture/12-repo-and-boundaries.md).
`.dependency-cruiser.cjs` is authoritative.

## Commands

| Command                                          | Does                                                                                                                         |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| `pnpm verify`                                    | **The definition of done.** lint, typecheck, test, boundaries, guard, specs:check, docs:check, rust:check. CI runs the same. |
| `pnpm verify:fast`                               | Affected packages only (lint, typecheck, test) plus boundaries and guard. Runs on pre-push.                                  |
| `pnpm lint` / `pnpm format`                      | Biome check / write                                                                                                          |
| `pnpm typecheck` / `pnpm test` / `pnpm build`    | Turbo across the workspace                                                                                                   |
| `pnpm boundaries`                                | dependency-cruiser trust-zone rules (C-24 and friends)                                                                       |
| `pnpm guard`                                     | `repo-guard all`                                                                                                             |
| `pnpm specs:gen` / `pnpm specs:check`            | regenerate `specs/dist` and Rust types / fail on drift                                                                       |
| `pnpm docs:check`                                | names, agents-sync, adr-index, constraints                                                                                   |
| `pnpm rust:check`                                | cargo fmt, clippy `-D warnings`, test                                                                                        |
| `pnpm eval:replay`                               | keyless replay evals (PR gate). `pnpm eval:record` is maintainer-only.                                                       |
| `pnpm dev`                                       | mprocs dev processes                                                                                                         |
| `pnpm gh:bootstrap`                              | labels, milestones, issues, rulesets (dry run by default)                                                                    |
| `pnpm --filter @hn/<name> typecheck\|test\|lint` | one package                                                                                                                  |

Setup: [docs/guides/dev-setup.md](docs/guides/dev-setup.md).

## Hard rules

[CONSTRAINTS.md](CONSTRAINTS.md) is canonical: each rule, why, and the check that enforces it. Cite IDs; never restate or renumber.

- [C-01](CONSTRAINTS.md#c-01) agentd holds no secrets, DB handle or keychain access
- [C-02](CONSTRAINTS.md#c-02) hostd is the only MCP client
- [C-03](CONSTRAINTS.md#c-03) all egress through the host gateway
- [C-04](CONSTRAINTS.md#c-04) local_only data never leaves the node (per-run taint)
- [C-05](CONSTRAINTS.md#c-05) host dependency allowlist; no agent SDK/harness-core/llm/pack-format in host
- [C-06](CONSTRAINTS.md#c-06) children spawn only via launcher + hn-jail
- [C-07](CONSTRAINTS.md#c-07) sandbox fails closed (no silent unjailed fallback)
- [C-08](CONSTRAINTS.md#c-08) hn-jail v1 profiles: no network for skill scripts/engined
- [C-09](CONSTRAINTS.md#c-09) one socket per child; identity = socket
- [C-10](CONSTRAINTS.md#c-10) host-minted run-scope handles
- [C-11](CONSTRAINTS.md#c-11) child grants ≤ parent; maxSpawnDepth=1
- [C-12](CONSTRAINTS.md#c-12) hooks/permissions evaluated only in hostd, tighten-only, fail closed
- [C-13](CONSTRAINTS.md#c-13) approvals bound to call hash; money never automated
- [C-14](CONSTRAINTS.md#c-14) tool-name grammar
- [C-15](CONSTRAINTS.md#c-15) no runtime-minted executable code
- [C-16](CONSTRAINTS.md#c-16) MCP servers/scripts pinned; drift suspends
- [C-17](CONSTRAINTS.md#c-17) user data migrates only via lenses
- [C-18](CONSTRAINTS.md#c-18) specs/dist generated only; spec-schema imports only zod
- [C-19](CONSTRAINTS.md#c-19) tainted runs write candidate memory only; memory rendered as data
- [C-20](CONSTRAINTS.md#c-20) no trace/telemetry export
- [C-21](CONSTRAINTS.md#c-21) no secrets in logs/prompts/specs/repo
- [C-22](CONSTRAINTS.md#c-22) signed artifacts; updater ≥2.12.0 requireSignedVersion
- [C-23](CONSTRAINTS.md#c-23) relay is blind
- [C-24](CONSTRAINTS.md#c-24) trust-zone import boundaries (zones, public entries, no app→app)
- [C-25](CONSTRAINTS.md#c-25) supply chain (onlyBuiltDependencies, cargo-deny, OSV, unsafe confined)
- [C-26](CONSTRAINTS.md#c-26) structured logs, never user content
- [C-27](CONSTRAINTS.md#c-27) prompt surface versioned (prompts only in packs/core; bump+changelog+cassettes; code uses tiers not model IDs)
- [C-28](CONSTRAINTS.md#c-28) no real PII in prompts/fixtures/evals/cassettes
- [C-29](CONSTRAINTS.md#c-29) untrusted text enters context only via fenceUntrusted / quarantined reader
- [C-30](CONSTRAINTS.md#c-30) host never parses untrusted pack/skill files in-process

Also: never edit generated files (`specs/dist/**`, `crates/hn-specs/src/generated/**`, recorded cassettes, `__golden__/`,
`__snapshots__/`, lockfiles, `docs/adr/README.md`, `.github/CODEOWNERS`); run the command that writes them. Paths in
`.github/sensitive-paths.txt` need a "Security review" block in the PR body.

## Naming

Current names only; [docs/glossary.md](docs/glossary.md) is canonical and `repo-guard names` fails on retired names.
Key retirements (the glossary has the full table):

<!-- naming-lint:allow -->
keeper, noded → hostd · agent host → agentd (harness runtime) · AgentSpec → AgentDefinition · Coordinator → main agent ·
llm-router → `@hn/llm` · agent-runtime → `@hn/harness-core` · @hn/prompts, packages/prompts → `packs/core` ·
@hn/renderer → `@hn/spec-renderer` · packages/skills → `@hn/pack-format` · conn.<id>.<tool> → `mcp__<server>__<tool>` ·
registry kind connector → `mcp_server`, policy → `permission` · engine_binding → `engine`
<!-- naming-lint:end -->

## LLM-facing code

1. No secrets or real PII (names, emails, phones, national IDs, addresses, real messages) in prompts, fixtures,
   cassettes, evals, test names or commits. Synthetic personas from `@hn/testkit`, `example.com`/`.test` only (C-21, C-28).
2. Prompts live only in `packs/core/**/*.md`. No instruction-bearing string literal over ~200 chars in `apps/agentd` or
   `packages/harness-core` (C-27).
3. A prompt-surface change (prompt, tool description, model ID) bumps the version, adds a `packs/core/CHANGELOG.md`
   entry and re-records cassettes ([change-a-prompt](docs/guides/change-a-prompt.md), C-27).
4. Tool schemas are generated from Zod (`spec-schema` → `specs/dist`), never hand-written; names pass the grammar (C-14, C-18).
5. All model output goes through the generated validator. Never `JSON.parse` plus a cast; never regex-scrape model text.
6. Untrusted text enters context only through `fenceUntrusted()`; memory is always rendered as data (C-19, C-29).
7. Every new spec field that can hold user data declares a data class; there is no default (C-04).
8. No trace or telemetry export; SDK tracing off at construction (C-20).
9. Code names model tiers (`local|small|large|inherit`), never model IDs (C-27, [ADR-0025](docs/adr/README.md#adr-0025)).
10. Unit tests use `ReplayProvider`; live providers only when `HN_EVAL_MODE=live`. PR CI has no keys.
11. Never hand-edit cassettes outside `evals/cassettes/synthetic/`. An LLM judge is never a merge gate ([ADR-0026](docs/adr/README.md#adr-0026)).

## Workflows

| Task                                               | Guide                                                                   |
| -------------------------------------------------- | ----------------------------------------------------------------------- |
| Set up the repo                                    | [dev-setup](docs/guides/dev-setup.md)                                   |
| Work a task card                                   | [work-a-task](docs/guides/work-a-task.md)                               |
| Add a package or crate                             | [add-a-package](docs/guides/add-a-package.md)                           |
| Change a contract (Zod, fixtures, migrations)      | [change-a-spec](docs/guides/change-a-spec.md)                           |
| Change a prompt, tool description or model routing | [change-a-prompt](docs/guides/change-a-prompt.md)                       |
| Record a decision                                  | [write-an-adr](docs/guides/write-an-adr.md)                             |
| Add or change a constraint                         | [add-a-constraint](docs/guides/add-a-constraint.md)                     |
| Code and test conventions                          | [conventions](docs/dev/conventions.md) · [testing](docs/dev/testing.md) |

Write an ADR when a change is hard to reverse, crosses a trust boundary, or changes a contract or dependency rule.
Accepted ADRs are superseded, never edited.

## Task flow

- Work comes from task cards: `tasks:` front matter in `docs/workstreams/WSnn-*.md` (later steps are
  decomposed at the end of the previous one). Task ID `WSnn-Pn-kk`, e.g. `WS02-P1-03`.
- **One task = one PR = one session.** One primary package, ≤400 changed lines excluding generated files, tests included.
  Stay inside the card's `paths`. Start only when every `depends_on` task is done in `docs/plan/STATUS.md`.
- Branch `wsNN/pN-kk-slug` (e.g. `ws02/p1-03-event-log`). Never commit or push to `main`; squash-merge via PR.
- **WIP ≤ 3** open agent PRs. PRs for `security: true` cards merge **one at a time**, after a `sandbox-reviewer`
  verdict pasted into the PR's Security review block and a human review.
- Commits: Conventional Commits, scope = package dir or `repo|docs|adr|ci|deps|plan`, footer `Refs: WSnn-Pn-kk`,
  DCO `Signed-off-by` ([conventions](docs/dev/conventions.md#commits-and-branches)).

## Definition of done

1. Scope matches the task card; no unrelated changes; diff stays inside the card's `paths`.
2. `pnpm verify` is green (CI `ci-ok` runs the same).
3. New behaviour has tests at the right layer ([testing](docs/dev/testing.md)); a bug fix has a regression test that failed first.
4. No `.only`, no unexplained `.skip`, no lowered thresholds; goldens, snapshots and cassettes changed only by
   their regenerate command, with the diff explained in the PR.
5. Spec changed: generated output committed, valid and invalid fixtures, compat check passes, version bumped, upcaster
   (or a changelog reason until schema 1.0) if breaking ([change-a-spec](docs/guides/change-a-spec.md)).
6. Boundaries hold: a new host dependency has an allowlist entry with reason and ADR; sensitive paths have a reviewer
   pass and a completed Security review block.
7. Errors are typed (`HnError` codes), none swallowed; no user content or secrets in logs.
8. README and `AGENTS.md` updated if a public API or boundary changed; a decision has an ADR; a new invariant has a
   CONSTRAINTS entry **and** its check.
9. Conventional Commit with scope, `Refs:` and DCO sign-off; task status updated in `docs/plan/STATUS.md`.

## Where docs live

| Need                                    | Where                                                                                                                                                                                                                                        |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Why the system is shaped this way       | [docs/architecture/](docs/architecture/README.md), [docs/adr/](docs/adr/README.md)                                                                                                                                                           |
| Product and privacy design              | `docs/design/`                                                                                                                                                                                                                               |
| Threat model, reporting                 | [docs/security/threat-model.md](docs/security/threat-model.md), [SECURITY.md](SECURITY.md)                                                                                                                                                   |
| Scope, phases, steps, status            | [roadmap](docs/plan/roadmap.md), [phases.yml](docs/plan/phases.yml), [accelerated-plan](docs/plan/accelerated-plan.md) (order of work), [implementation-steps](docs/plan/implementation-steps.md) (reference), [STATUS](docs/plan/STATUS.md) |
| Workstreams and task cards              | [docs/workstreams/](docs/workstreams/README.md)                                                                                                                                                                                              |
| How-to procedures                       | `docs/guides/`                                                                                                                                                                                                                               |
| Code and test conventions               | `docs/dev/`                                                                                                                                                                                                                                  |
| Release, rollback, keys, nightly triage | `docs/ops/`                                                                                                                                                                                                                                  |
| Contributing                            | [CONTRIBUTING.md](CONTRIBUTING.md)                                                                                                                                                                                                           |

## Hooks are UX, CI is the authority

Claude Code hooks and lefthook call the same `tools/repo-guard` checks for fast feedback. They can be wrong or bypassed;
CI (`ci-ok`, the only required check) is the gate ([ADR-0031](docs/adr/README.md#adr-0031)). When a hook blocks you,
run the command it names. Never `--no-verify`, never disable lefthook, never edit a guard to make it pass.
