---

id: ADR-0025
title: Express models as tiers and keep routing in host-owned config
status: Accepted
date: 2026-12-17
deciders: [maintainer]
source: Implementation doc › Agent runtime (model routing); council round 1 (Oracle)
supersedes: []
constraints: [C-04, C-27]
tags: [llm, routing, config]
---

# ADR-0025: Express models as tiers and keep routing in host-owned config

## Context

Jobs need different models: a local 4B-class model for untrusted text, small cloud models for routing and proposals, a large cloud model for the pack-architect. Model IDs change often and each change can shift behaviour. The host enforces data class and meters spend, so routing that lives in agentd or in a pack could be changed by the very code it constrains.

## Decision

Code and `AgentDefinition`s reference **tiers** (`local`, `small`, `large`, `inherit`), never model IDs (C-27); the mapping lives in host-owned config.

- Schema `ModelRouting` in `@hn/spec-schema`; shipped default `apps/host/config/model-routing.default.json`: job → tier, tier → provider and model, tier → maximum data class, price per million tokens for the budget meter, fallback order.
- agentd gets a read-only view over IPC; `@hn/evals` reads the same file. Packs can never change routing.
- Fallback: cloud strong → cloud fast → queue. `local_only` data never falls back to the cloud (C-04).
- A model ID change is a prompt-surface change: maintainer-triggered live eval before merge ([ADR-0026](0026-eval-gating-and-recorded-responses.md)).

## Options considered

| Option                                    | Pros                                                 | Cons                                                   | Why not                          |
| ----------------------------------------- | ---------------------------------------------------- | ------------------------------------------------------ | -------------------------------- |
| Host-owned config, tiers in code (chosen) | Enforcement and metering beside the data-class check | One more config file to version                        | —                                |
| Routing in `packs/core`                   | Next to the prompts                                  | Packs are installable data                             | A pack must never change routing |
| Model IDs in agentd code                  | Simple                                               | Every model swap is a code change; agentd only advises | Violates C-27                    |

## Consequences

- **Easier:** swapping models without code changes; consistent routing across runtime and evals.
- **Harder:** cassettes key on model ID, so a swap requires re-recording.

## Revisit when

Users need per-pack model preferences beyond tiers, or local models replace a cloud tier.

## Links

[02-harness](../architecture/02-harness.md) · [14-testing-and-evals](../architecture/14-testing-and-evals.md) · [ADR-0005](0005-openai-agents-sdk-behind-llm.md) · [ADR-0018](0018-egress-gateway-and-taint.md)
