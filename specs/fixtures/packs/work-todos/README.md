# Reference pack: work-todos

**Golden fixture, never bundled.** Installed only by explicit developer or user action (T9). Used by
`evals/` (routing, proposals, pack-architect reproduction) and `e2e/`.

- `pack.json` — manifest (`homenode.fixture: true`, `bundled: false`).
- `agents/work-todos.md` — hand-written AgentDefinition (v0.1 draft).
- `intent.md` — the golden intent and the expected shape the pack-architect must reproduce,
  validator-equivalent (v1 exit criterion, T18). Its intent deliberately needs one absent source,
  so it also tests "missing capabilities are listed, never approximated".

Data classes: message text `local_only`; task stubs `pseudonymizable`. Replies are drafts only.
All data is synthetic (C-28).
