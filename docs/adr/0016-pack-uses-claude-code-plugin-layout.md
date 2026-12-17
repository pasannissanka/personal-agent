---

id: ADR-0016
title: Use the Claude Code plugin layout for packs; compile the core pack to registry JSON
status: Accepted
date: 2026-12-17
deciders: [maintainer]
source: Agent harness doc › Renames (on-disk pack layout); earlier chair decisions (pack code name); council round 1 (Architect, Oracle)
supersedes: []
constraints: [C-05, C-21, C-27, C-30]
tags: [packs, registry, prompts]
---

# ADR-0016: Use the Claude Code plugin layout for packs; compile the core pack to registry JSON

## Context

Packs bundle agents, skills, hooks, MCP configs and data-plane objects, which is what a Claude Code plugin bundles. Users will import those plugins. "Plugin" already means something else in Tauri and Expo. The host must load the built-in pack without linking a pack parser (C-05, C-30), and every prompt the model reads needs one versioned home.

## Decision

A **pack** uses the same on-disk layout as a Claude Code plugin; the registry in the host is the source of truth and files are only the import, export and authoring format, converted by one codec (`@hn/pack-format`) with round-trip tests.

- Layout: `pack.json` (superset of `.claude-plugin/plugin.json`; import also accepts Pi `package.json`), `PACK.md`, `agents/<name>.md`, `skills/<name>/SKILL.md`, `hooks/hooks.json`, `.mcp.json` (secrets only as `${vault:<ref>}`, C-21), and `tools/`, `entity-types/`, `lenses/`, `queries/`, `triggers/`, `permissions/`, `surfaces/`.
- The built-in `packs/core` holds `HOME.md`, `agents/coordinator.md` (main agent), `agents/pack-architect.md`, and `system/*.md` for prompts that are not agents (the L0 harness prompt and others). Prompts live only here (C-27).
- `tools/codegen` compiles `packs/core` to registry JSON; the host loads that trusted JSON and never links `pack-format`. Untrusted packs are parsed only in a jailed worker (C-30).
- Per-agent `MEMORY.md` is user data and never ships inside a pack.

## Options considered

| Option                                               | Pros                                            | Cons                                                    | Why not                                                                       |
| ---------------------------------------------------- | ----------------------------------------------- | ------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Claude Code plugin layout, code name "pack" (chosen) | Native import; no clash with Tauri/Expo plugins | Codec must round-trip several formats                   | —                                                                             |
| Code name "plugin" with `plugin__` prefix            | Matches Claude Code exactly                     | Collides with Tauri and Expo plugins                    | Recorded dissent in [ADR-0001](0001-agent-harness-architecture-and-naming.md) |
| Host parses pack files directly                      | No codegen step                                 | Puts a parser of untrusted input in the trusted process | Violates C-30                                                                 |

## Consequences

- **Easier:** importing and exporting Claude Code plugins; reviewing prompt diffs in one folder.
- **Harder:** `prompt-guard` requires a version bump, changelog entry and re-recorded cassettes for every prompt change ([ADR-0026](0026-eval-gating-and-recorded-responses.md)).

## Revisit when

Claude Code's plugin format changes incompatibly, or third-party packs (v2) need signing metadata in `pack.json`.

## Links

[05-registry](../architecture/05-registry.md) · [change a prompt](../guides/change-a-prompt.md) · [ADR-0007](0007-ship-specs-not-use-cases.md) · [ADR-0029](0029-skill-import-format.md)
