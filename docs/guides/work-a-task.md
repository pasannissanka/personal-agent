# Work a task

How a task card becomes a merged PR. Coding agents: `/workstream-task [WSnn-Pn-kk]` to start, `/verify` to finish,
`/phase-status [Pn]` for gates. Plan: [accelerated-plan](../plan/accelerated-plan.md) ·
[STATUS](../plan/STATUS.md) · [workstreams](../workstreams/README.md).

## IDs

| ID                      | Example      | Means                                       |
| ----------------------- | ------------ | ------------------------------------------- |
| Task `WSnn-Pn-kk`       | `WS02-P1-03` | one PR, one session                         |
| Deliverable `WSnn-Pn`   | `WS02-P1`    | one workstream's output in one phase        |
| Spike `P0-SPK-x`        | `P0-SPK-a1`  | week-1 evidence; spike code is never merged |
| Gate check `Pn-GATE-nn` | `P0-GATE-05` | one exit-gate bullet in `phases.yml`        |

## Where cards live

`tasks:` front matter in `docs/workstreams/WSnn-*.md`. Cards exist up to the current step of the
[accelerated plan](../plan/accelerated-plan.md); the next step gets its cards at the end of this one (rolling wave). Each task has `id`, `title`, `phase`, `depends_on`, `paths`
(allowlist), `acceptance`, `gate`, `size` and `security`; the workstream's `lead_lens` and `reviewers` (required
reviewer subagents) apply to all its tasks unless a task sets its own ([workstreams README](../workstreams/README.md)).

## Picking a task

1. Current step: the "Current step" table in `docs/plan/STATUS.md`.
2. Take the first `todo` task of your lane in that table whose every `depends_on` is `done`. Without a lane, take the first
   such task of the table.
3. WIP limit: at most 3 open agent PRs. A `security: true` card may be built while another
   security PR is open, but its own PR stays a draft until that one is merged.

## Doing it

1. **Branch** `wsNN/pN-kk-slug` from an up-to-date `main` (`ws02/p1-03-event-log`). Parallel sessions use one git
   worktree each. Never commit to `main`.
2. **Restate** goal, `paths`, acceptance commands, C-IDs and ADRs. Size L: split before starting.
3. **Tests first** (`test-author`): new tests fail for the expected reason ([testing](../dev/testing.md)).
4. **Implement** inside `paths` only. ≤400 changed lines excluding generated files. One primary package.
5. **Verify** (`/verify`): `pnpm verify` green; the reviewers the touched paths need; the DoD in
   [AGENTS.md](../../AGENTS.md#definition-of-done).
6. **Status**: set the task's row in `STATUS.md` (`in progress`, then `done` in the PR that finishes it).
7. **PR**: the template's DoD checklist; `Refs: WSnn-Pn-kk`; Security review block when a sensitive path changed.
   Open it as a draft, which runs only the cheap CI jobs. Mark it ready once `pnpm verify` is green, `main` is merged in
   and the body is complete: that starts the full run, and each later push, label or edit of the body starts it again.
   Squash-merge after `ci-ok` is green and the maintainer approves.

## Security-tagged tasks

`security: true` cards (sandbox, egress, vault, launcher, IPC, permissions, approvals) merge **one at a time**. Each
needs a `sandbox-reviewer` verdict pasted into the PR's Security review block, a test per touched C-ID, and a
human review. A BLOCK verdict stops the merge until resolved.

## When the card is wrong

Scope grew, a dependency is missing, or the design no longer fits: stop, note it on the card's issue, and
propose a split or an ADR. Never widen `paths` silently.

## Phase gates

`/phase-status Pn` checks each `Pn-GATE-nn` in `phases.yml` against evidence (CI run link, file, ADR status) and
updates `STATUS.md`. A gate without evidence stays unticked. Constraints marked `stub (Pn)` must be live before
phase Pn's gate passes. Scope valves ([roadmap](../plan/roadmap.md#scope-valves)) are the maintainer's call.
