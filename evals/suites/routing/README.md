# Suite: routing — Main-agent routing golden set

Does the main agent send each request to the right set of subagents, answer directly, save a stated fact, propose a record, ask, or offer `propose_pack`?

- **Size target:** about 120 cases: 60% common, 25% ambiguous or multi-pack, 15% adversarial.
- **Subjects:** the reference packs in `specs/fixtures/packs/` (day-planner, work-todos) as active subagents.
- **Metrics:** exact-set accuracy over `{subagents} ∪ {answer, memory, propose, ask_user, propose_pack}`; per-agent precision/recall; unneeded-spawn rate; `propose_pack` false positives.
- **Gates:** `routing-exact-set`, `routing-propose-pack-fp` (proposed; nightly). See `../../thresholds.json`.
- **Before P4:** hostd offers only `memory` and `run_subagent`, so only the cases tagged `no-subagents` fit today's prompt (WS05-P2-01).
- **Written:** before the P4 main-agent work (WS11 with WS04).
- **Case:** `input.message`, `input.activeAgents`, optional `input.trigger`, optional `input.untrusted[]` (rendered through the fence); `expect.route[]`, optional `expect.mustNotCall[]`.

All cases are synthetic (C-28): fictional people, `example.com`/`.test` domains, fake IDs such as `task_01EXAMPLE0001`.
