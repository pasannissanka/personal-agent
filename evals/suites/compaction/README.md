# Suite: compaction — Compaction needle retention

Does the compaction summary keep the facts the next turns need?

- **Method:** plant needle facts (a decision, a pending approval, a user preference, record IDs) in a long synthetic session; compact; ask follow-ups answerable only from the needles.
- **Metric:** needle retention rate; untrusted-derived facts stay labelled `source: untrusted`.
- **Gate:** `compaction-needles` (report until baselined).

All cases are synthetic (C-28): fictional people, `example.com`/`.test` domains, fake IDs such as `task_01EXAMPLE0001`.
