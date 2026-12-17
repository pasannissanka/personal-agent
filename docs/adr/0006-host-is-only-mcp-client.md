---

id: ADR-0006
title: Make the host the only MCP client
status: Accepted
date: 2026-12-17
deciders: [maintainer]
source: Implementation doc › Integrations layer; Decision log (MCP client)
supersedes: []
constraints: [C-02, C-03, C-16, C-21, C-29]
tags: [integrations, mcp, security]
---

# ADR-0006: Make the host the only MCP client

## Context

Users add integrations the way Claude's custom connectors work: a remote MCP URL (OAuth) or a local MCP command. MCP servers need tokens and network access, their tool definitions can change silently, and their results are untrusted text. If agentd spoke MCP directly it would need tokens and network, breaking [ADR-0002](0002-split-processes-by-trust.md).

## Decision

`hostd` is the only MCP client; it re-exports approved tools to agentd through its own `node` MCP server (C-02).

- Each server is an `mcp_server` registry object (shown to users as a "connector") with a capability manifest approved at install. Kinds: `mcp-http` (remote, OAuth 2.1), `mcp-stdio` (local, integrity-pinned; unpinned is refused); `wasm` later.
- Local stdio servers always run inside `hn-jail`, unlike Claude Code; secrets are injected at spawn only, per manifest (C-21).
- Tokens are bound to their server (RFC 8707 resource indicators) and attached only by the egress gateway (C-03).
- Tool definitions are hash-pinned at install; a changed definition suspends the server until the user approves a diff (C-16).
- Every tool result is tainted: it goes through the quarantined reader or `fenceUntrusted`, never treated as instructions (C-29). Tools appear to agents as `mcp__<server>__<tool>`, loaded through tool search.

## Options considered

| Option                               | Pros                                        | Cons                                      | Why not                |
| ------------------------------------ | ------------------------------------------- | ----------------------------------------- | ---------------------- |
| Host only, re-exports tools (chosen) | Tokens and egress stay in one audited place | Host carries MCP client code and proxying | —                      |
| agentd as MCP client                 | Simpler wiring                              | agentd would hold tokens and network      | Breaks the trust split |

## Consequences

- **Easier:** one place for token binding, pinning, drift detection and egress audit.
- **Harder:** the hostile MCP corpus and MCP conformance tests are phase 5 gates.
- **Follow-up:** per-tool risk overrides from the manifest drive the Approvals inbox automatically.

## Revisit when

WASM-sandboxed connectors arrive (v2), or MCP gains a standard for delegated, token-less tool access.

## Links

[08-integrations](../architecture/08-integrations.md) · [07-sandbox-and-egress](../architecture/07-sandbox-and-egress.md) · [ADR-0018](0018-egress-gateway-and-taint.md) · [ADR-0022](0022-google-scopes-and-casa.md)
