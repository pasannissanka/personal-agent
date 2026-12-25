---

name: workstream-task
description: Start a task card - pick it (or the first unblocked task of the current phase), check its dependencies, create the branch, restate scope and definition of done, and plan tests first. Manual only.
argument-hint: "[WSnn-Pn-kk]"
allowed-tools: Read, Grep, Glob, Task, Bash(git status*), Bash(git switch*), Bash(git branch*), Bash(git log*), Bash(git worktree _), Bash(gh pr list_)
disable-model-invocation: true
---

# workstream-task

Follow `docs/guides/work-a-task.md`. Cards: `tasks:` front matter in `docs/workstreams/WSnn-*.md` (field names in
`docs/workstreams/README.md`). Status: `docs/plan/STATUS.md`. Order and lanes: `docs/plan/accelerated-plan.md`.

## Steps

1. **Pick.**
   - With `$ARGUMENTS`: load that card. Stop if it does not exist.
   - Without: read the "Current step" table in `STATUS.md`. Take the first task of this session's lane, or of the
     table when no lane was named, whose status is `todo` and whose every `depends_on` is `done`. Report the choice
     and the next two candidates.
2. **Check.** Every `depends_on` is `done` in `STATUS.md`. Count open agent PRs (`gh pr list`); stop at 3 (WIP limit).
   For `security: true`, stop if another security PR is open.
3. **Branch.** `git switch -c wsNN/pN-kk-<slug>` from an up-to-date `main` (or a worktree for parallel sessions).
   Never work on `main`.
4. **Restate** in ≤10 lines: goal, `paths` allowlist, `acceptance`, `gate`, `size`, `security`, `lead_lens` and
   `reviewers` (workstream front matter, or the task's own if set), the C-IDs and ADRs cited. Size L: stop and split.
5. **Tests first.** Hand the behaviour to the `test-author` subagent; confirm the new tests fail.
6. Mark the task `in progress` in `STATUS.md` (same PR). Implement inside `paths` only.
7. Finish with `/verify`. The PR body uses the template; commits carry `Refs: <task ID>`.
