---

id: ADR-0031
title: Enforce repo guardrails with one repo-guard tool, CI as authority
status: Accepted
date: 2026-12-17
deciders: [maintainer]
source: council round 2 chair decisions (T1, T3, T11, T12, T13); round 1 (Craftsman, Warden)
supersedes: []
constraints: [C-05, C-18, C-21, C-24]
tags: [repo, guardrails, ci, agents]
---

# ADR-0031: Enforce repo guardrails with one repo-guard tool, CI as authority

## Context

Coding agents write most of the code and fail in predictable ways: editing generated files or goldens, adding `.skip`, importing across a trust boundary, adding a host dependency, "fixing" a guard by editing it. Prose in AGENTS.md lowers the rate; only mechanical checks stop it. Separate scripts for hooks, lefthook and CI drift apart. On an empty repo a boundary rule passes trivially, so nobody knows whether it works. CODEOWNERS cannot gate a solo owner's own PR.

## Decision

Every repo check is one subcommand of **`tools/repo-guard`** (`@hn/repo-guard`, zero npm dependencies, run with Node 24 type stripping), called from Claude Code hooks, lefthook and CI. **CI is the authority; hooks are UX.**

- Subcommands: `names`, `agents-sync`, `constraints`, `generated`, `sensitive-paths`, `host-deps`, `prompt-guard`, `pii-scan`, `adr-index`, `all`; dependency-cruiser enforces C-24 import rules named `C-NN-<slug>`.
- Each check ships fixture violations in `tools/repo-guard/fixtures/` that prove it fires.
- `.github/sensitive-paths.txt` is the single list of sensitive globs (tagged with C-IDs): the hook turns edits into `ask`, CI requires a completed "Security review" block in the PR body, and CODEOWNERS is generated from it.
- The only required status check is `ci-ok`; `pnpm verify` is the full definition of done.
- Agents cannot weaken their own guardrails: `.claude/settings.json`, `.claude/hooks/**` and `tools/repo-guard/**` are denied to agent edits. Hooks are `.mjs` (Windows is a target). Every package has `AGENTS.md` and a `CLAUDE.md` containing `@AGENTS.md`.

## Options considered

| Option                                                          | Pros                                                  | Cons                           | Why not                 |
| --------------------------------------------------------------- | ----------------------------------------------------- | ------------------------------ | ----------------------- |
| One repo-guard, CI authoritative, sensitive-paths file (chosen) | One implementation, tested checks, solo-workable gate | A tool to maintain             | —                       |
| Separate tools per check                                        | Smaller units                                         | Hooks, lefthook and CI drift   | Duplication             |
| CODEOWNERS review as the gate                                   | Native GitHub                                         | Cannot gate the owner's own PR | Theatre for a solo repo |
| Hooks as enforcement                                            | Immediate feedback                                    | Bypassable via Bash            | Not authoritative       |

## Consequences

- **Easier:** agents get precise, C-ID-tagged failures; one place to add a check.
- **Harder:** changes to guardrails need a human edit and review.
- **Follow-up:** `adr-index` generates [the ADR index](README.md).

## Revisit when

A check needs a dependency (move it out of repo-guard), or a second maintainer makes CODEOWNERS review meaningful.

## Links

[12-repo-and-boundaries](../architecture/12-repo-and-boundaries.md) · [CONSTRAINTS](../../CONSTRAINTS.md) · [AGENTS](../../AGENTS.md) · [add a constraint](../guides/add-a-constraint.md) · [ADR-0023](0023-monorepo-tooling.md)
