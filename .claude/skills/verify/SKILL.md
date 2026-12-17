---

name: verify
description: Run the definition of done before saying a task is finished - pnpm verify, the reviewer subagents the touched paths require, and the DoD checklist. Use before every "done", before opening a PR, and after fixing review findings.
argument-hint: "[--fast]"
allowed-tools: Read, Grep, Glob, Task, Bash(pnpm verify*), Bash(pnpm guard*), Bash(pnpm eval:replay*), Bash(pnpm --filter _), Bash(git status_), Bash(git diff*), Bash(git log*)
---

# verify

The definition of done is in `AGENTS.md`; `pnpm verify` is what CI (`ci-ok`) runs.

## Steps

1. `git diff --name-only main...HEAD` plus uncommitted changes = the touched set. Every path must be inside the
   task card's `paths`; flag the rest.
2. Run `pnpm verify` (`pnpm verify:fast` only with `--fast`, mid-task). Prompt surface touched: also
   `pnpm eval:replay`. Fix failures at the cause. Never skip, `.only`, lower a threshold or edit a generated file.
3. Run the reviewers the touched set requires (see `CLAUDE.md`): `boundary-reviewer` for new or moved packages,
   cross-zone imports and dependency changes; `sandbox-reviewer` for any path in `.github/sensitive-paths.txt`; `prompt-reviewer`
   for the prompt surface; `spec-steward` report present for spec changes. Resolve every BLOCK.
4. Walk the 9 DoD items in `AGENTS.md`; answer each with evidence (command output, file, test name).
5. Sensitive paths: draft the PR's "Security review" block (C-IDs, reviewer verdict, tests per C-ID, new crossing points).
6. Report: verify result, reviewer verdicts, DoD table, anything left open. Say "done" only if all are green.
