---

id: ADR-0029
title: Import skills into one Skill object; only SKILL.md scripts execute, jailed (v1.1)
status: Accepted
date: 2026-12-17
deciders: [maintainer]
source: Implementation doc › Integrations (skills), Phase 7; Decision log (Skills); council round 1 (Architect, Strategist)
supersedes: []
constraints: [C-08, C-11, C-15, C-16, C-29, C-30]
tags: [skills, v1.1, import]
---

# ADR-0029: Import skills into one Skill object; only SKILL.md scripts execute, jailed (v1.1)

## Context

v1.1 is skills import only. Users will bring Claude/Agent Skills (`SKILL.md` folders), Codex `AGENTS.md`, Cursor rules (`.mdc`) and Claude slash commands. These formats differ, are untrusted input, and some carry scripts. A skill must never widen what the user granted, and the host must not parse untrusted files in-process.

## Decision

Every source format is normalized into **one internal Skill object**; only `SKILL.md` scripts execute, in sandboxes.

| Source format                              | Maps to                                                               | Executes?                                       |
| ------------------------------------------ | --------------------------------------------------------------------- | ----------------------------------------------- |
| Claude / Agent Skills `SKILL.md` folder    | Skill: description, body, resources, scripts                          | Scripts only, jailed under the skill's manifest |
| Codex `AGENTS.md`                          | Skill: instructions only                                              | Never                                           |
| Cursor rules (`.mdc`)                      | Skill: instructions; activation globs mapped to pack or entity scopes | Never                                           |
| Claude slash commands (`.claude/commands`) | Skill: manual activation (`userInvocable: true`)                      | Never                                           |

- Skill fields: id, description, source format and hash, activation (always, model-chosen, manual), body, resources, scripts, requested tools, trust level, data clearance.
- Progressive disclosure: agents see the index (name, description); the body loads via the `skill` tool; resources on demand; scripts run last, only through the host (`run_skill_script`).
- Scripts run in `hn-jail` sibling sandboxes launched by the host, never nested in agentd: pure computation, no network or sockets, class read (C-08); unpinned scripts are refused (C-16).
- A skill's `allowed-tools` can narrow what the user granted, never widen it (C-11).
- Import parsing runs jailed: `@hn/pack-format` stays a pure codec, called from the `agentd import` worker (`apps/agentd/src/import`); the host receives JSON (C-30). The install card shows the manifest and a quarantined-reader summary; skill text is untrusted (C-29).

## Options considered

| Option                                                   | Pros                                                               | Cons                                          | Why not                                              |
| -------------------------------------------------------- | ------------------------------------------------------------------ | --------------------------------------------- | ---------------------------------------------------- |
| One Skill object; only SKILL.md scripts execute (chosen) | One loader and card; Cursor rules and AGENTS.md treated as prompts | Some imported "commands" lose shell behaviour | —                                                    |
| Execute every format's embedded commands                 | Feature parity with source tools                                   | Prompts become programs                       | Cursor rules and AGENTS.md are prompts, not programs |
| Parse imports in the host                                | No extra worker                                                    | Untrusted parser in the trusted process       | Violates C-30                                        |

## Consequences

- **Easier:** one install card and one review path for all formats.
- **Harder:** the v1.1 gate: import golden tests, a corpus of at least 20 public skills with 0 crashes, a hostile-skill corpus with 0 escapes.

## Revisit when

v2 lets skill scripts call core tools under the invoker's grant.

## Links

[08-integrations](../architecture/08-integrations.md) · [roadmap](../plan/roadmap.md) · [WS12 skills import](../workstreams/WS12-skills-import.md) · [ADR-0015](0015-no-runtime-minted-capabilities.md) · [ADR-0017](0017-os-sandboxing-via-hn-jail.md)
