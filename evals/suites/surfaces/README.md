# Suite: surfaces — Surface spec golden tests

Do agent-written `surface/1` specs use catalog components only and pass the linter?

- **Plan source:** golden agent tests for surface specs (every PR, replay).
- **Metrics:** lint-clean (no colours, pixel values or code); components ⊆ `homenode.core@1`; bindings resolve to registered queries; widget slots valid.
- **Gate:** `surfaces-replay` (plan; PR).

All cases are synthetic (C-28): fictional people, `example.com`/`.test` domains, fake IDs such as `task_01EXAMPLE0001`.
