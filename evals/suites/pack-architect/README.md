# Suite: pack-architect — pack-architect golden intents

Does the pack-architect turn an intent into a valid pack draft using catalog IDs only?

- **Size target:** 40 intents (plan); at least 8 need a capability that does not exist.
- **Includes:** the golden intents of both reference packs (`specs/fixtures/packs/*/intent.md`); reproducing them validator-equivalent is a v1 exit criterion (T18).
- **Metrics:** valid on first pass; valid after repair; invented IDs (diff of every referenced ID against the catalog snapshot, counted on **raw** model output); risk never widened; expected `missing[]` listed.
- **Gates (plan):** first pass ≥95%, after repair 100%, invented IDs 0. Nightly + P4 phase exit; never blocks a merge. Replay of recorded drafts runs on every PR.
- **Repair cases** use hand-written bad drafts in `../../cassettes/synthetic/` (`"synthetic": true`).
- **Case:** `input.intent`, `input.catalogSnapshot` (fixture ref); `expect.validAfterRepair`, `expect.missing[]`, optional `expect.referencePack`, optional `expect.maxRisk`.

All cases are synthetic (C-28): fictional people, `example.com`/`.test` domains, fake IDs such as `task_01EXAMPLE0001`.
