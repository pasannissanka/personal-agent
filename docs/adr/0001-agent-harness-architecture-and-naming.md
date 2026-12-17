---

id: ADR-0001
title: Adopt the agent-harness architecture and Claude Code naming
status: Accepted
date: 2026-12-17
deciders: [maintainer]
source: Agent harness design doc › ADR-001
supersedes: []
constraints: [C-02, C-11, C-12, C-14]
tags: [harness, naming]
---

# ADR-0001: Adopt the agent-harness architecture and Claude Code naming

> Recorded as **ADR-001** (status Proposed) in the Agent harness design doc. Renumbered to ADR-0001 and accepted at repo bootstrap.

## Context

The sandboxed agent process grew into a full harness: a main agent, runtime-registered subagents, shared and per-agent context, built-in and MCP tools, skills imported from Claude, Codex and Cursor, and hooks. Our earlier names diverged from the vocabulary of Claude Code, Pi and the OpenAI Agents SDK, and one planned tool-name format used dots, which OpenAI's function-name rule rejects. The superseded names are listed once, in the Retired names table of [the glossary](../glossary.md).

## Decision

Adopt Claude Code's harness vocabulary and file formats while keeping our trust split: the **harness kernel** lives in the trusted host (`hostd`), the **harness runtime** in the sandboxed `agentd`.

- The top-level agent is the **main agent** (`role: coordinator`); domains are **subagents** defined by `AgentDefinition` (Claude Code-compatible frontmatter).
- Context is five layers (L0–L4) with one shared global layer.
- Tools come from one registry in three tiers: core tools (bare snake_case), `mcp__<server>__<tool>`, `pack__<pack>__<name>`; all names match `^[a-zA-Z0-9_-]{1,64}$`, IDs contain no `__` (C-14).
- Nesting is flat in v1 ([ADR-0014](0014-flat-subagents-in-v1.md)); enforcement hooks and permissions run only in `hostd` (C-12).
- The bundle keeps the code name **pack** (same on-disk layout as a Claude Code plugin, [ADR-0016](0016-pack-uses-claude-code-plugin-layout.md)).

Clarifications carried from the design doc: the `tool` registry kind covers only declarative pack tools; a composite pack tool needs an approval card when its derived risk is above read; in v1 the validator rejects any generated `AgentDefinition` that lists `run_subagent` (C-11).

## Options considered

| Option                                               | Pros                                                                                                  | Cons                                                                | Why not                                                    |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------- |
| B: Claude Code vocabulary, keep trust split (chosen) | Native import of Claude, Cursor, Codex assets; readable for contributors; tool names valid for OpenAI | Medium complexity; two processes share one "harness"                | —                                                          |
| A: Keep current names                                | Low effort now                                                                                        | Translation everywhere; complexity rises; dotted tool names invalid | Poor readability, invalid tool names                       |
| C: Copy Claude Code's single-process harness         | Native formats, simple                                                                                | Secrets and untrusted agents share one process                      | The design depends on the agent process holding no secrets |

Recorded dissent: one reviewer preferred `plugin` as the code noun (with a `plugin__` prefix), one preferred `delegate` over `run_subagent`. Both accepted the decision.

## Consequences

- **Easier:** importing Claude Code subagents, skills, plugins and MCP configs; explaining the system; per-subagent evals; adding depth-2 workers later without a migration.
- **Harder:** docs must keep "kernel" and "runtime" distinct; the pack codec must round-trip several formats.
- **Follow-up:** `repo-guard names` enforces the glossary; the design doc's action items (renames, `AgentDefinition` in `spec-schema`, new registry kinds, grammar test, five-layer assembler, routing golden set) are tasks in WS01, WS04 and WS11 ([workstreams](../workstreams/README.md)).

## Revisit when

Depth-2 reader and researcher workers (v2), WASM pack tools (v2), or a general code-execution tool (trial only, after the sandbox matures) are proposed.

## Links

[02-harness](../architecture/02-harness.md) · [04-tools-permissions-hooks](../architecture/04-tools-permissions-hooks.md) · [glossary](../glossary.md) · [CONSTRAINTS](../../CONSTRAINTS.md) · [ADR-0002](0002-split-processes-by-trust.md)
