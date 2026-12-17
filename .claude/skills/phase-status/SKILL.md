---

name: phase-status
description: Check a phase's exit gate against evidence (CI runs, files, ADR status) and update docs/plan/STATUS.md. Never ticks a gate without evidence. Manual only.
argument-hint: "[Pn]"
allowed-tools: Read, Grep, Glob, Edit, Bash(git log*), Bash(git status*), Bash(gh run list*), Bash(gh run view*), Bash(gh pr list*), Bash(pnpm verify*), Bash(pnpm guard*)
disable-model-invocation: true
context: fork
---

# phase-status

Gates as data: `docs/plan/phases.yml`. Checklist and log: `docs/plan/STATUS.md`. Steps: `docs/plan/implementation-steps.md`.
Procedure: `docs/guides/work-a-task.md#phase-gates`.

## Steps

1. Phase = `$ARGUMENTS` or the current phase in `STATUS.md`.
2. For each `Pn-GATE-nn` in `phases.yml`, find evidence: a CI run URL (`gh run list`), a file path, an ADR whose
   status is no longer Proposed, a test whose title cites the C-ID. A claim without evidence stays unticked.
3. For each task in the phase table, confirm its status against merged PRs (`Refs: WSnn-Pn-kk`).
4. List constraints still `stub (Pn)` for this phase in `CONSTRAINTS.md`; the gate requires them live.
5. Edit `STATUS.md` only: tick gates with an `Evidence:` link, update task statuses, `Updated:` date, and one log row.
   Never edit `phases.yml` or the roadmap (scope changes are the maintainer's, via WS00).
6. Report: gates met / open, blocking tasks, schedule against the phase weeks, and whether a scope valve applies
   (`docs/plan/roadmap.md#scope-valves`). Recommend; do not apply valves.
