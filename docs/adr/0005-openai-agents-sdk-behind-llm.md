---

id: ADR-0005
title: Run the harness runtime on the OpenAI Agents SDK behind @hn/llm
status: Accepted
date: 2026-12-17
deciders: [maintainer]
source: Implementation doc › Agent runtime; Decision log (Agent SDK)
supersedes: []
constraints: [C-03, C-05, C-20, C-27]
tags: [harness, llm, agentd]
---

# ADR-0005: Run the harness runtime on the OpenAI Agents SDK behind @hn/llm

## Context

agentd needs an agent loop with tool calls, MCP support, and approval interruptions whose state can be persisted and resumed hours later. Models must be routed **per call**: local `llama-server` for untrusted text, small or large cloud models for planning. The runtime must hold no keys and send all traffic through the host.

## Decision

agentd runs the **OpenAI Agents SDK** behind our own model-provider layer, `@hn/llm`.

- The SDK reaches `llama-server` through a custom base URL and other providers through the AI SDK adapter (beta).
- All model and MCP traffic goes to the host's `/llm/*` and `/mcp/*` proxy over a local socket via the base URL and a custom fetch; the host attaches keys and enforces data class (C-03), so routing in agentd only advises ([ADR-0025](0025-model-tiers-and-routing-config.md)).
- The SDK's default trace export is disabled at construction; traces stay in the host's store (C-20).
- Approval pauses (the SDK's interruption and resume state) are persisted by the host.
- `apps/host` never imports the SDK, `@hn/llm` or `@hn/harness-core` (C-05).

**agentd runtime (Bun or Node):** to be recorded here after spike b ([ADR-0003](0003-host-typescript-on-bun.md)). Result: _pending_.

## Options considered

| Option                                      | Pros                                                                      | Cons                                                                                | Why not                                       |
| ------------------------------------------- | ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | --------------------------------------------- |
| OpenAI Agents SDK behind `@hn/llm` (chosen) | Per-call routing; custom base URL; interruption/resume state; MCP support | AI SDK adapter is beta; Bun support unproven                                        | —                                             |
| Claude Agent SDK                            | Native Claude Code formats                                                | Runs the Claude Code binary, loads skills only from disk, routes models per process | Fails per-call routing and in-memory registry |
| Own loop                                    | Full control                                                              | Rebuilds loop, interruptions and MCP plumbing the SDK already provides              | Not worth it for v1                           |

## Consequences

- **Easier:** swapping providers inside `@hn/llm`; replay testing with a `ReplayProvider` ([ADR-0026](0026-eval-gating-and-recorded-responses.md)).
- **Harder:** tracking SDK releases; keeping the adapter boundary thin.
- **Follow-up:** spike b result; open question whether the AI SDK adapter leaves beta ([open questions](../plan/open-questions.md)).

## Revisit when

Spike b fails on both runtimes, the SDK drops custom base URLs or resume state, or the adapter stays unstable after P1 week 2 (risk R2).

## Links

[02-harness](../architecture/02-harness.md) · [ADR-0001](0001-agent-harness-architecture-and-naming.md) · [ADR-0018](0018-egress-gateway-and-taint.md)
