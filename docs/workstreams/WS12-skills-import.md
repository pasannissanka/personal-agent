---

id: WS12
title: "Skills import (v1.1)"
lead_lens: "Oracle (formats, disclosure), Warden (sandboxing)"
reviewers: [sandbox-reviewer, prompt-reviewer, spec-steward]
owns:

- "apps/agentd/src/import/**"
- "evals/suites/skills/**"
  depends_on: [WS01, WS03, WS04, WS06, WS07]
  phases: [P7]
  tasks: []

---

# WS12 Skills import (v1.1)

**Mission:** outside skills come in as one `Skill` registry object and never widen tools. This is the whole of v1.1 ([roadmap.md](../plan/roadmap.md#v11-p7-skills-import-only)).

## Owns

`apps/agentd/src/import` (the jailed import worker; the host never parses skill files in process, C-30) and the skills eval suite. No tasks until the P6 gate review decomposes P7 (rolling wave).

## Depends on

WS01 (`Skill` spec), WS03 (sibling sandboxes), WS04 (progressive disclosure), WS06 (install-card reader summary), WS07 (skill card).

## Deliverables by phase

| Deliverable | Content                                                                                                                                                                                                                                             | Acceptance                |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| WS12-P7     | Importers for Claude `SKILL.md` folders, Codex `AGENTS.md`, Cursor `.mdc` and `.claude/commands`, each mapped to one `Skill` (ADR-0029); `!cmd` lines become declared scripts; only `SKILL.md` scripts execute, and only through `run_skill_script` | `P7-GATE-01`…`P7-GATE-05` |

## Constraints touched

C-08 (no network or sockets for skill scripts), C-11 (skills never widen tools), C-15, C-16 (scripts pinned; unpinned refused), C-29, C-30.

## ADRs

ADR-0017, ADR-0029.

## Done when

The v1.1 exit criteria in [roadmap.md](../plan/roadmap.md#v11-exit-criteria) are recorded as met in STATUS.md.

## Risks

No register entry yet. Skill scripts that call core tools are v2, not v1.1.
