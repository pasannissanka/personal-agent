# Suite: proposals — Per-subagent proposal evals on reference packs

Do reference-pack subagents return valid Proposals grounded in the records they were given?

Domain subagents are created at runtime, so the repo evaluates the **reference packs** only; user packs are covered at runtime by shadow activation.

- **Metrics:** schema valid; record IDs ⊆ L3 `contextRefs` (hallucinated IDs = 0); tools used ⊆ the definition's allowlist; constraints feasible in `engined`; the ids in `fixedIncludes` stand in `fixed` of the `solve` call.
- **Gates:** `proposals-*` (proposed; PR replay + nightly).
- **Case:** `input.agent` (fixture path), `input.brief`, `input.contextRefs[]`, `input.fixtureRecords` (testkit seed); `expect.*` flags.

All cases are synthetic (C-28): fictional people, `example.com`/`.test` domains, fake IDs such as `task_01EXAMPLE0001`.
