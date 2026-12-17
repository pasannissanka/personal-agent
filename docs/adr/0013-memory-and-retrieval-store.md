---

id: ADR-0013
title: Store memory and retrieval in SQLCipher with sqlite-vec and FTS5
status: Accepted
date: 2026-12-17
deciders: [maintainer]
source: Agent harness doc › Memory and retrieval; Overview doc › Core (storage)
supersedes: []
constraints: [C-01, C-04, C-19]
tags: [memory, retrieval, storage]
---

# ADR-0013: Store memory and retrieval in SQLCipher with sqlite-vec and FTS5

## Context

Agents need standing instructions that must always apply, exact answers over structured personal data ("next three shifts"), and fuzzy recall over emails and documents. Everything is personal data and must stay encrypted on the node, filtered by each run's data clearance. Runs that read untrusted content must not be able to rewrite global memory.

## Decision

All memory lives in the host's embedded database: SQLite (WAL) encrypted with **SQLCipher**, **sqlite-vec** for vectors and **FTS5** for keywords; only `hostd` holds the handle (C-01).

- `HOME.md`, `PACK.md`, `AGENT.md` and `MEMORY.md` are `memory` rows rendered for the model and for export, not files on disk.
- Retrieval by kind: instructions always loaded; structured data by exact `query`/`get_entity`; unstructured content by hybrid `search`.
- `search`: filter first in SQL by clearance, type, time and pack scope (local-only chunks are never candidates for a cloud-calling run, C-04) → vector and FTS5 top matches → reciprocal rank fusion → recency and context boosts → at most 50 results.
- Embeddings come from a small local model; the embedding model ID is stored per chunk.
- Tainted runs write only candidate memory; `MEMORY.md` (≤200 lines) is rendered fenced as data (C-19).

## Options considered

| Option                                            | Pros                                                                         | Cons                                                                                                            | Why not     |
| ------------------------------------------------- | ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ----------- |
| SQL filter + hybrid vector/FTS5 with RRF (chosen) | Rules always apply; exact queries for structured data; names and IDs survive | Two indexes to maintain                                                                                         | —           |
| Vector search for everything                      | One mechanism                                                                | Retrieval can miss rules; similarity returns wrong rows for structured questions; embeddings blur names and IDs | Correctness |
| Keyword search only                               | Simple, exact                                                                | No fuzzy recall ("that email about the roster change")                                                          | Recall      |

## Consequences

- **Easier:** one encrypted store to back up; clearance filtering in one place.
- **Harder:** native extensions inside a compiled Bun binary (spike a1, [ADR-0003](0003-host-typescript-on-bun.md)); full reindex when the embedding model changes.
- **Follow-up:** embedding model choice after the spike; retrieval eval suite with a clearance-leakage metric ([ADR-0026](0026-eval-gating-and-recorded-responses.md)).

## Revisit when

Spike a1 fails, or retrieval evals show hybrid ranking below target on the golden corpus.

## Links

[03-context-and-memory](../architecture/03-context-and-memory.md) · [06-data-model](../architecture/06-data-model.md) · [ADR-0018](0018-egress-gateway-and-taint.md)
