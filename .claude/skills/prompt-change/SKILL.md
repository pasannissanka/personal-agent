---

name: prompt-change
description: Change a prompt, a tool description or the model routing config safely - bump the version, write the changelog entry, replay, hand off recording, and get a prompt-reviewer pass. Use for any edit under packs/core/, specs/fixtures/packs/, evals/suites/, or apps/host/config/model-routing.default.json.
argument-hint: <path of the prompt or config file> <what to change>
allowed-tools: Read, Grep, Glob, Edit, Bash(pnpm guard*), Bash(pnpm eval:replay*), Bash(pnpm --filter @hn/evals _), Bash(git diff_), Bash(git status*)
---

# prompt-change

Follow `docs/guides/change-a-prompt.md`. Rules: C-27 (versioned prompt surface), C-28 (no real PII),
C-29 (fence untrusted text). Decisions: ADR-0025 (tiers and routing), ADR-0026 (eval gating).

## Steps

1. **Classify** the change from `$ARGUMENTS`:
   - output schema or contract → **major**; behaviour or instruction → **minor**; wording only → **patch**.
   - tool description (in `@hn/spec-schema`) or a model ID in `model-routing.default.json` is also a
     prompt-surface change; treat as minor unless only wording.
2. **Edit** the file. Keep the section skeleton; keep tiers, not model IDs; examples stay synthetic.
3. **Bump** that file's frontmatter `version` (not the pack's, unless `pack.json` changed).
4. **Changelog:** add the newest entry under the file's section in `packs/core/CHANGELOG.md`:
   `- <version> · <date> · <what> · why: <reason> · eval: pending`.
5. **Check:** run `pnpm guard` (prompt-guard, pii-scan, names). Fix every finding.
6. **Replay:** run `pnpm eval:replay`. A cassette miss on the affected suites is expected after a
   surface change. Any other failure is a bug in your change: fix it.
7. **Recording is maintainer-only.** Do not run `pnpm eval:record` or touch keys. Never hand-edit a
   cassette outside `evals/cassettes/synthetic/`. In the PR body, list the suites to re-record and, for
   minor/major, ask for a live run; the maintainer updates `evals/baselines/` and replaces `eval: pending`.
8. **Review:** run the `prompt-reviewer` subagent on the diff and resolve every BLOCK.
9. **Report:** classification, version bump, suites affected, guard and replay results, open items.

Note: until P1 the replay and record scripts are stubs that print `stub (P1): ...`; say so in the report.
