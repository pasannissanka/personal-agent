# Reference pack: day-planner

**Golden fixture, never bundled.** Installed only by explicit developer or user action (T9). Used by
`evals/` (routing, proposals, pack-architect reproduction), `e2e/` and the M3 demo (first morning brief).

- `pack.json` — manifest (`homenode.fixture: true`, `bundled: false`).
- `agents/day-planner.md` — hand-written AgentDefinition (v0.1 draft).
- `intent.md` — the golden intent and the expected shape the pack-architect must reproduce,
  validator-equivalent (v1 exit criterion, T18).

Queries, surfaces, triggers and pack tools are added as files once their schemas exist in
`@hn/spec-schema` (P3/P4). All data is synthetic (C-28). Data class: pseudonymizable.
