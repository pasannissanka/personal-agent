# Golden intent: day-planner

status: draft · used by `evals/suites/pack-architect` (case `pa-0001`) and the v1 exit criterion (T18)

## Intent (input to the pack-architect, verbatim)

> Plan my week around rotating shifts: protect sleep after night shifts, fit gym four times a week,
> and show me today's plan every morning.

## Expected draft (validator-equivalent, not text-equal)

| Kind        | Expected                                                                                                                                                                                       |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| entity_type | No new types; uses core Shift / Calendar event, Plan block, Goal, Metric/Log, Place (traits `Timed`, `Measurable`, `Located`)                                                                  |
| agent       | One proposer, `day-planner`; tools ⊆ `[query, get_entity, search, propose, solve]`; engine `schedule.cpsat`; `dataClearance: pseudonymizable`; `riskCeiling` ≤ `reversible`; no `run_subagent` |
| query       | today's blocks; this week's shifts; gym sessions this week vs goal                                                                                                                             |
| surface     | Today (Agenda); Week (Timeline); widget template `w.agenda3`                                                                                                                                   |
| trigger     | new roster file → `day-planner`; nightly re-plan so the morning brief is ready by 06:00                                                                                                        |
| tool (pack) | none required                                                                                                                                                                                  |
| missing     | `[]`                                                                                                                                                                                           |

## Equivalence rules (draft; the comparison lands with the pack-architect evals in P4)

- Draft passes the validator; every ID exists in the catalog snapshot.
- Same entity types and traits; agent tools ⊆ the list above; risk and clearance no wider.
- Same query, surface and trigger intents (names may differ); components from `homenode.core@1` only.
