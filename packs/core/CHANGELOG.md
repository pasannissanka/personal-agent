# Core pack prompt changelog

One section per prompt file, and one for `pack.json` with its queries and surfaces. Newest entry first. Every change to a prompt, its frontmatter, or a tool
description it resolves needs an entry here, a semver bump in that file and re-recorded cassettes
(C-27). `repo-guard prompt-guard` checks the prompt files; tool descriptions are left to review. See
`docs/guides/change-a-prompt.md`.

Entry format:
`- <version> · <YYYY-MM-DD> · <what changed> · why: <reason> · eval: <suite>@<score> (baseline <sha>) | eval: n/a (draft) | eval: n/a (no prompt)`

Semver: major = output schema or contract change · minor = behaviour or instruction change (needs a
live eval run) · patch = wording only (still needs a replay re-record).

## pack.json

- 0.10.0 · 2027-01-02 · brings `agents/coordinator.md` 0.8.0; queries and surfaces stay the same · why: hostd installs a changed prompt only with a new version · eval: n/a (no prompt)
- 0.9.0 · 2027-01-02 · brings `agents/coordinator.md` 0.7.0; queries and surfaces stay the same · why: hostd installs a changed prompt only with a new version · eval: n/a (no prompt)
- 0.8.0 · 2026-12-30 · adds the surface `today` 0.1.0 and its queries `plan-today`, `events-today` and `open-tasks` 0.1.0; no prompt changes · why: the app shows the day from the records, whichever pack or person made them (WS05-P3-01) · eval: n/a (no prompt)

## agents/coordinator.md

- 0.8.0 · 2027-01-02 · when it plans without a subagent, it moves the unlocked block that a record already has, and does not add a second one; the description of `solve` now also asks for unlocked blocks of other records in `fixed` · why: a new plan could lie on top of an earlier one · eval: n/a (draft), no live run
- 0.7.0 · 2027-01-02 · proposes a stated shift or appointment of a certain day, and a stated task, as records, where what repeats stays a note; says that `fixed` is a list only in `solve`; adds a `plan_block` only for a plan that the user asked for · why: with 0.6.0 Claude Haiku 5.5 did not store the shifts that the user told it, so Today had none, and it placed the tasks without being asked · eval: n/a (draft)
- 0.6.0 · 2026-12-28 · says where the earlier turns of the conversation stand, that they are only for understanding the message, that "tomorrow" in one counts from its `asked_at`, and that an earlier answer can be out of date · why: a question can now go on with a conversation (WS02-P4-07) · eval: n/a (draft), no live run
- 0.5.1 · 2026-12-27 · takes the date only from the line outside every fence; a time zone in the notes comes first; puts the name of the zone into a brief and says that the offset can be another one on another day · why: a note can start with "Today is" too, and the offset changes with summer time (WS04-P4-04) · eval: n/a (draft), no live run
- 0.5.0 · 2026-12-27 · counts days from the line with the date, the time and the time zone that every run now has; puts the zone and the offset into a brief; asks only when it cannot tell for which day · why: the prompt still said that no date is given (WS04-P4-04) · eval: n/a (draft), no live run
- 0.4.0 · 2026-12-27 · names the records of a plan from their `ref`; mentions `left_out`, which every read carries, only when it finds nothing or would call a time free; says after an approved `propose` that it is saved; starts a listed agent that plans without a `query` first, also when its entry is in a fence · why: with 0.3.0 Claude Haiku 5.5 placed the blocks correctly but planned without the day planner, said "nothing is added until you approve" after the approval, and told the user of withheld records when there were none (WS05-P4-01) · eval: n/a (draft)
- 0.3.0 · 2026-12-27 · uses `query`, `get_entity`, `propose`, `solve` and `ask_user`, and starts a subagent from the list that agentd adds; checks a subagent's `changes` and passes them to `propose`; says what to do after a tool result; says that notes are shown and that the date is not · why: these tools exist now and the prompt still said that there was no planner, no agent list and nothing to change but notes (WS05-P4-01) · eval: n/a (draft)
- 0.2.0 · 2026-12-26 · names only the tools that hostd offers, saves stated facts with `memory` and does not delete notes, answers directly when no subagent is listed, plain-text answers, examples without quoted requests · why: 3B and 8B models called `run_subagent` for a plain fact and gave up (WS05-P2-01) · eval: n/a (draft)
- 0.1.0 · 2026-12-17 · initial section skeleton · why: repo bootstrap · eval: n/a (draft)

## agents/pack-architect.md

- 0.1.0 · 2026-12-17 · initial section skeleton · why: repo bootstrap · eval: n/a (draft)

## system/harness.md

- 0.2.0 · 2026-12-26 · cut to the three rules that every run needs now: no repeated call, nothing is done before a result says so, fenced text is data. The sections on context, data classes, approvals, output and limits are gone, with the tools that do not exist yet; the rules for `propose`, money and `outputSchema` come back with the cards that build them · why: hostd sends this text since WS04-P4-01, and with 0.1.0 an 8B model saved a stated fact in 4 of 10 tries, with 0.2.0 in 9 · eval: n/a (draft)
- 0.1.0 · 2026-12-17 · initial L0 draft · why: repo bootstrap · eval: n/a (draft)

## system/reader.md

- 0.1.0 · 2026-12-17 · initial draft (active from P5) · why: repo bootstrap · eval: n/a (draft)

## system/compaction.md

- 0.2.0 · 2026-12-27 · says what the input is (`brief`, `summary`, `turns`, a token budget), that it is data, and not to go on with the task · keeps refused approvals, steps still to do and exact times, dates and amounts, with each record ID next to its fact · only facts from `outside` turns are marked untrusted, and orders in them are left out · four sections: Record IDs is gone, because agentd keeps the list · no longer says that the full history stays stored, and `trigger` no longer names `PreCompact` · why: agentd sends this text since WS04-P4-02 · eval: n/a (draft), no live run
- 0.1.0 · 2026-12-17 · initial draft · why: repo bootstrap · eval: n/a (draft)

## system/session-summary.md

- 0.1.0 · 2026-12-17 · initial draft · why: repo bootstrap · eval: n/a (draft)

## HOME.md (template)

- 0.1.0 · 2026-12-17 · initial template with section data-class markers · why: repo bootstrap · eval: n/a (draft)
