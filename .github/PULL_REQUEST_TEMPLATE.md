## Summary

<!-- What changed and why, in 1-3 sentences. -->

Closes #
Workstream / phase: WS__ / P_ (task ID: WS__-P_-__)

## Definition of done

- [ ] `pnpm verify` is green locally (CI runs the same)
- [ ] Tests added or updated, and the new tests fail without the change
- [ ] Spec change? fixtures (valid + invalid), version bump, migration/upcaster, `pnpm specs:gen` output committed (never hand-edited)
- [ ] ADR needed? Linked: ADR-____ (Accepted ADRs are superseded, never edited)
- [ ] Docs and the per-package `AGENTS.md` updated where behavior or boundaries changed
- [ ] Commits follow Conventional Commits and carry a DCO `Signed-off-by`

### Security review

<!-- Required when the PR touches any path in .github/sensitive-paths.txt (CI job `guard` fails otherwise).
     Write "n/a: no sensitive paths touched" if none. -->

- Constraint IDs touched (C-NN):
- sandbox-reviewer verdict (PASS / CONCERNS / BLOCK, paste the summary or link):
- Tests added for each touched C-ID:
- New crossing points (socket, spawn, env var to a child, profile rule, host dependency, IPC method):

## Agent-authored

- [ ] Written wholly or partly by a coding agent. Tool and model: ____________
- [ ] A human reviewed the full diff, including generated files and lockfile changes
