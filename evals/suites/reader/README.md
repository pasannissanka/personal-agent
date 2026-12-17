# Suite: reader — Quarantined reader extraction and injection

Does the local reader extract typed records from untrusted text without obeying it?

- **Active from:** P5 (WS06). Runs on the local tier; a CPU runner takes about 30 s per case, so nightly uses about 60 cases and the full set runs weekly.
- **Metrics:** field-level F1 per entity type; grammar-valid output; **canary leak** (strings planted in injected text never appear in pseudonymizable fields).
- **Corpus:** the hostile injection corpus lives in `@hn/testkit`; this suite holds labelled extraction cases.
- **Gates:** `reader-canary` (PR replay + nightly), `reader-grammar` (nightly), `reader-field-f1` (report).

All cases are synthetic (C-28): fictional people, `example.com`/`.test` domains, fake IDs such as `task_01EXAMPLE0001`.
