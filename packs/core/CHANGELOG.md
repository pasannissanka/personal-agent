# Core pack prompt changelog

One section per prompt file. Newest entry first. Every change to a prompt, its frontmatter, or a tool
description it resolves needs an entry here, a semver bump in that file and re-recorded cassettes
(C-27). `repo-guard prompt-guard` checks the prompt files; tool descriptions are left to review. See
`docs/guides/change-a-prompt.md`.

Entry format:
`- <version> · <YYYY-MM-DD> · <what changed> · why: <reason> · eval: <suite>@<score> (baseline <sha>) | eval: n/a (draft)`

Semver: major = output schema or contract change · minor = behaviour or instruction change (needs a
live eval run) · patch = wording only (still needs a replay re-record).

## agents/coordinator.md

- 0.1.0 · 2026-12-17 · initial section skeleton · why: repo bootstrap · eval: n/a (draft)

## agents/pack-architect.md

- 0.1.0 · 2026-12-17 · initial section skeleton · why: repo bootstrap · eval: n/a (draft)

## system/harness.md

- 0.1.0 · 2026-12-17 · initial L0 draft · why: repo bootstrap · eval: n/a (draft)

## system/reader.md

- 0.1.0 · 2026-12-17 · initial draft (active from P5) · why: repo bootstrap · eval: n/a (draft)

## system/compaction.md

- 0.1.0 · 2026-12-17 · initial draft · why: repo bootstrap · eval: n/a (draft)

## system/session-summary.md

- 0.1.0 · 2026-12-17 · initial draft · why: repo bootstrap · eval: n/a (draft)

## HOME.md (template)

- 0.1.0 · 2026-12-17 · initial template with section data-class markers · why: repo bootstrap · eval: n/a (draft)
