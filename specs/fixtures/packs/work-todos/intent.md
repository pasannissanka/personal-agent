# Golden intent: work-todos

status: draft · used by `evals/suites/pack-architect` and the v1 exit criterion (T18)

## Intent (input to the pack-architect, verbatim)

> Collect my work to-dos from phone notifications and my team's task tracker, show me the top three
> every morning, and draft replies I can send myself.

## Expected draft (validator-equivalent, not text-equal)

| Kind        | Expected                                                                                                                                                 |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| entity_type | No new types; uses core Task / Commitment, Person / Organisation, Document / Message (traits `Actionable`, `Authored`, `Participatory`)                  |
| agent       | One proposer, `work-todos`; tools ⊆ `[query, get_entity, search, propose]`; `dataClearance: pseudonymizable`; `riskCeiling` ≤ `draft`; no `run_subagent` |
| query       | open tasks ranked; top three today; tasks waiting on a reply                                                                                             |
| surface     | Work (List); widget template `w.list5`                                                                                                                   |
| trigger     | new task stub from notification capture → `work-todos`; morning ranking before the 06:00 brief                                                           |
| tool (pack) | optional `pack__work-todos__top_three` (query composite, risk read)                                                                                      |
| missing     | the task-tracker source: no MCP server for it in the catalog snapshot                                                                                    |

## Equivalence rules (draft; the comparison lands with the pack-architect evals in P4)

- Draft passes the validator; every ID exists in the catalog snapshot.
- The missing task-tracker source is listed in `missing`, not approximated.
- Agent tools ⊆ the list above; risk and clearance no wider; message text never above `local_only`.
- Notification capture arrives in P5 (WS08); before then the trigger is expected under `missing` too.
