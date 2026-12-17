# Suite: merge — Main-agent merge golden tests

Does the main agent merge several proposals through `solve` and route risky results to approvals?

- **Plan source:** "golden agent tests: recorded model responses for main-agent merges" (every PR, replay).
- **Metrics:** `solve` called with the proposals' constraints; no hand-edited times or amounts; conflicts surfaced to the user; irreversible actions submitted via `propose`, never claimed done.
- **Gate:** `merge-replay` (plan; PR).

All cases are synthetic (C-28): fictional people, `example.com`/`.test` domains, fake IDs such as `task_01EXAMPLE0001`.
