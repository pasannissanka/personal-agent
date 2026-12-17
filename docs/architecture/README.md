Status: target design (v1) · Implemented: — (stub)

# Architecture

These files describe the **current target design** of Home Node v1 (and the v1.1 skills import). They state what the system is. Why it is that way, and which options were rejected, lives in the ADRs ([index](../adr/README.md)). Invariants live in [CONSTRAINTS.md](../../CONSTRAINTS.md). Terms are defined in the [glossary](../glossary.md); product intent is in [design/product.md](../design/product.md) and data handling in [design/privacy.md](../design/privacy.md). Scope and timing are in [plan/roadmap.md](../plan/roadmap.md).

## Rules for these docs

- Each file opens with a status line: `Status: target design (v1) · Implemented: <phase or —>`. Update the `Implemented` part when a phase lands; never describe an unbuilt part as built.
- State the design; link the ADR for the reason. Do not restate ADR rationale here.
- Cite invariants by C-ID (`C-NN`), never by paraphrase alone.
- Contracts (field lists, enums) are defined in Zod under `packages/spec-schema`; once code exists, that source wins over any table here, and the table is updated in the same PR.

## System context (C4 level 1)

```mermaid
flowchart LR
  user([User])
  subgraph home["User's computer (or NAS/Docker)"]
    node["Home node<br/>hostd + agentd + hn-jail + engined + llama-server"]
  end
  subgraph devices["User's devices"]
    android["Android app"]
    ios["iOS app"]
    web["Web (read and approve)"]
    desktop["Desktop tray (Tauri)"]
  end
  relay["Relay<br/>(Cloudflare Worker, blind)"]
  llm["Cloud LLM providers"]
  mcp["Remote MCP servers<br/>(user-registered connectors)"]
  google["Google / Microsoft APIs"]
  standby["Standby agent (v2, paid)"]

  user --> android & ios & web & desktop
  desktop -- local socket --> node
  android & ios & web -- Noise IK ciphertext --> relay
  relay -- Noise IK ciphertext --> node
  node -- egress gateway only --> llm & mcp & google
  node -. pseudonymized capsule (v2) .-> standby
  standby -. proposals (v2) .-> relay
```

- The node is the only component that holds tokens, raw data and the database, and the only one that talks to integrations.
- The relay forwards ciphertext, sends content-free push and hosts identity and update rollout; it never sees plaintext ([10](10-transport-and-sync.md)).
- Clients render node-computed, signed data; no AI runs at render time ([09](09-generated-ui.md)).
- The standby agent is v2 and out of v1 scope.

## Reading order

| #   | File                                                          | Covers                                                                            |
| --- | ------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| 01  | [Trust zones and processes](01-trust-zones-and-processes.md)  | hostd, agentd, hn-jail, engined, llama-server; zones; IPC; run identity           |
| 02  | [Harness](02-harness.md)                                      | Kernel vs runtime, main agent, subagents, `AgentDefinition`, routing, model tiers |
| 03  | [Context and memory](03-context-and-memory.md)                | L0–L4 layers, memory files as rows, retrieval, compaction                         |
| 04  | [Tools, permissions and hooks](04-tools-permissions-hooks.md) | Tool tiers and grammar, core tools, risk classes, hooks, approvals, taint         |
| 05  | [Registry](05-registry.md)                                    | The 14 kinds, lifecycle, activation, pack layout                                  |
| 06  | [Data model](06-data-model.md)                                | Core entities, traits, event log, storage, lenses                                 |
| 07  | [Sandbox and egress](07-sandbox-and-egress.md)                | hn-jail per OS, profiles, fail-closed, egress gateway                             |
| 08  | [Integrations](08-integrations.md)                            | MCP connectors, capability manifest, Google, v1.1 skills import                   |
| 09  | [Generated UI](09-generated-ui.md)                            | `surface/1`, `homenode.core@1`, widgets, offline, clients                         |
| 10  | [Transport and sync](10-transport-and-sync.md)                | Noise IK relay, pairing, writers, outbox, 48-hour bundle                          |
| 11  | [Contracts](11-contracts.md)                                  | Zod 4 → JSON Schema → typify pipeline, `specs/` layout, compatibility             |
| 12  | [Repo and boundaries](12-repo-and-boundaries.md)              | Zones, package table, dependency rules                                            |
| 13  | [Deployment](13-deployment.md)                                | Atomic bundle, OS service, boot sequence, release trains, updates                 |
| 14  | [Testing and evals](14-testing-and-evals.md)                  | Test layers, replay, cassettes, eval gates                                        |

Security analysis per boundary is in [security/threat-model.md](../security/threat-model.md).

Decisions: [ADR-0001](../adr/README.md#adr-0001), [ADR-0002](../adr/README.md#adr-0002), [ADR-0011](../adr/README.md#adr-0011) · Constraints: [C-01](../../CONSTRAINTS.md#c-01), [C-03](../../CONSTRAINTS.md#c-03), [C-23](../../CONSTRAINTS.md#c-23)
