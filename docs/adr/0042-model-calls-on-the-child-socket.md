---
id: ADR-0042
title: Send model calls as IPC messages on the child's one socket
status: Accepted
date: 2026-12-24
deciders: [maintainer]
source: WS03-P1-05
supersedes: []
constraints: [C-03, C-04, C-09, C-10]
tags: [ipc, egress, harness]
decision: agentd sends a model call as a JSON-RPC request on the socket that already carries IPC, the host streams the answer back as events, and the egress gateway behind it takes a web Request and gives a Response.
---

# ADR-0042: Send model calls as IPC messages on the child's one socket

## Context

The launcher gives `agentd` one connected socket without a path, as descriptor 4, and that socket is its identity (C-09). It carries newline-delimited JSON-RPC. `@hn/llm` was written before that: it sends HTTP to a socket path, which no longer exists. Model calls need a way through, and their answers are streams.

## Decision

Model calls are one more kind of IPC message. The exact fields belong to the spec change (WS01-P1-05); this fixes the shape.

- `agentd` sends a request with the run handle, the job, the tier and the chat body as text. The handle is checked like that of a tool call (C-10).
- The host answers with events that carry pieces of the body, and then with the response to the request, which holds the status. `agentd` can stop a call with an event.
- Pieces are small, so a long answer does not hold up a tool call. The host reads from the provider only as fast as the socket takes it.
- The gateway does not know about frames. `Egress.llm()` takes a web `Request` and gives a `Response`; the connection translates. `Egress.mcp()` has the same form and is for the host's own MCP client only (C-02).
- `@hn/llm` gets a `fetch` from `agentd` instead of a socket path, and then needs no network module of its own.

## Options considered

| Option                                   | Pros                                                     | Cons                                                                                         | Why not                                                                   |
| ---------------------------------------- | -------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| JSON-RPC messages on the socket (chosen) | One socket, one parser, one place that checks the handle | Bodies are JSON inside JSON; streaming and stopping need messages of their own               | —                                                                         |
| A second socket for HTTP                 | `@hn/llm` and HTTP libraries work nearly as they are     | Two sockets are two identities to keep together; changes to C-09, `hn-jail` and the launcher | Weakens the rule that makes the caller certain                            |
| Multiplex raw streams on the socket      | Any protocol fits, no escaping                           | A second framing under the first, written by us, in front of untrusted input                 | More code to get wrong than the escaping costs                            |
| A socket with a path                     | `@hn/llm` works as it is                                 | Any process that reaches the path could connect; the jail would have to show it              | The launcher gives sockets no path, so that no other process can open one |

## Consequences

- **Easier:** `agentd` keeps one way out, and its transport can be tested with the frames of the contract cassettes. The gateway is tested as a function.
- **Harder:** `ipc-agent-request` and the host's events get new members, and the cassettes grow.
- **Debt accepted:** a large prompt is escaped and parsed twice. Prompts are far smaller than the paused states that already go this way.
- **Follow-up:** WS01-P1-05 changes the contract, dispatch, `agentd` and `@hn/llm`, before the loop (WS04-P1-03) needs it.

## Revisit when

Model input stops being mostly text, such as audio streams, or a measured turn spends noticeable time on the framing.

## Links

[01-trust-zones-and-processes](../architecture/01-trust-zones-and-processes.md) · [07-sandbox-and-egress](../architecture/07-sandbox-and-egress.md) · [ADR-0018](0018-egress-gateway-and-taint.md) · [ADR-0019](0019-run-scoped-capability-handles.md)
