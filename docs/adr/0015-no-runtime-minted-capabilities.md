---

id: ADR-0015
title: Allow no runtime-minted capabilities
status: Accepted
date: 2026-12-17
deciders: [maintainer]
source: Agent harness doc › Tool model (May an agent generate new capabilities?); Overview doc › Non-goals
supersedes: []
constraints: [C-08, C-15]
tags: [tools, security, packs]
---

# ADR-0015: Allow no runtime-minted capabilities

## Context

Generated subagents can be created freely only if they cannot create new capabilities. A model that writes code or tool schemas mid-run turns every prompt injection into code execution in the shared agentd process. Users still need custom behaviour per pack.

## Decision

Agents compose existing capabilities; they never mint executable code or tool schemas at runtime (C-15).

| Kind                                                  | v1                                                                                                                                | v2                                           |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| Composite pack tool (query, template, chain of tools) | Yes: authored by the pack-architect at pack build time, validated by the host; risk = highest step; each step re-checked per call | Same                                         |
| Skill with instructions only                          | Yes, after an approval card showing the diff                                                                                      | Same                                         |
| Skill with scripts                                    | Pure computation in `hn-jail`, no network or sockets, class read (C-08)                                                           | May call core tools under the caller's grant |
| WASM tool                                             | No                                                                                                                                | Yes, no capabilities, fuel and memory limits |
| General "run code over tools" tool                    | No                                                                                                                                | Trial at most                                |
| Model invents a tool schema during a run              | Never                                                                                                                             | Never                                        |

No `eval`, `new Function` or non-literal `import()` in host, agentd or client; no WebView for pack UI.

## Options considered

| Option                                | Pros                                                           | Cons                                            | Why not                                           |
| ------------------------------------- | -------------------------------------------------------------- | ----------------------------------------------- | ------------------------------------------------- |
| Declarative composition only (chosen) | Generated agents are safe to create; risk derivable statically | Less expressive packs                           | —                                                 |
| Code-execution tool in v1             | Very expressive                                                | Shared agentd process exposes every run's scope | Residual risk too high before the sandbox matures |

## Consequences

- **Easier:** validating packs; approval cards show the real risk.
- **Harder:** pack logic needs an expression language ([ADR-0028](0028-pack-logic-expression-language.md)).

## Revisit when

WASM tools are scheduled (v2), or a code-execution trial is proposed.

## Links

[04-tools-permissions-hooks](../architecture/04-tools-permissions-hooks.md) · [ADR-0007](0007-ship-specs-not-use-cases.md) · [ADR-0029](0029-skill-import-format.md)
