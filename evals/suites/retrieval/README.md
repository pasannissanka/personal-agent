# Suite: retrieval — Hybrid retrieval quality and clearance leakage

Does `search` (SQL filter → vector + FTS5 → RRF → boosts) return the right chunks, and never a chunk above the run's clearance?

- **No LLM:** embeddings come from the local model with a cache keyed by (model ID, chunk hash), so this suite runs on **every PR**.
- **Files:** `corpus.jsonl` (chunks with data class), `queries.jsonl` (query + run clearance), `qrels.jsonl` (relevance labels).
- **Metrics:** Recall@10, MRR, nDCG@10; ablation vector-only vs FTS-only vs RRF; **clearance leakage = 0** (plan P4 gate: no local-only field reaches a cloud agent).
- **Gates:** `local-only-to-cloud` (plan; PR + P4 exit), `retrieval-recall10` (proposed).

All cases are synthetic (C-28): fictional people, `example.com`/`.test` domains, fake IDs such as `task_01EXAMPLE0001`.
