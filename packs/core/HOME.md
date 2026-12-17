<!--
HOME.md TEMPLATE (L1 global context). status: draft · version: 0.1.0
- The user's real HOME.md is a `memory` row in the host store (scope: global), never a file in this repo.
  This file only seeds the first-run editor and the eval fixtures.
- Every value below is FICTIONAL (C-28). Replace via the approval card, never by hand in the repo.
- Each section carries a data-class marker. The host drops sections above a run's dataClearance
  before assembly (C-04), so a cloud-tier run never sees a `local_only` section.
- Budget: this template <= 1,200 tokens so L1 (HOME.md + computed brief + data-model digest) stays <= 2,000.
- No tool instructions here; those live in system/harness.md (L0).
-->

## Profile

<!-- hn:section id=profile dataClass=pseudonymizable -->
- Preferred name: {{preferred_name}} (example: "Sam Example")
- Time zone: {{iana_time_zone}} (example: "Etc/UTC")
- Work pattern: {{work_pattern}} (example: "rotating shifts: day 06:00-14:00, night 22:00-06:00")
- Languages: {{languages}} (example: "English")

## Goals

<!-- hn:section id=goals dataClass=pseudonymizable -->
- {{goal_1}} (example: "Gym four times a week")
- {{goal_2}} (example: "Seven hours of sleep after a night shift")
- {{goal_3}} (example: "Clear the top three work tasks before Friday")

## Standing preferences

<!-- hn:section id=preferences dataClass=shareable -->
- {{preference_1}} (example: "Short answers; bullet points over paragraphs")
- {{preference_2}} (example: "Plan the week on Sunday evening")
- {{preference_3}} (example: "Use 24-hour time")

## Rules (always / never)

<!-- hn:section id=rules dataClass=pseudonymizable -->
- Always: {{always_rule}} (example: "Keep a 30-minute buffer before a shift")
- Never: {{never_rule}} (example: "Never book gym within 7 hours of waking after a night shift")

## Notes for agents

<!-- hn:section id=agent-notes dataClass=pseudonymizable -->
- {{note_1}} (example: "Treat 'the clinic' as the work place")

## Private notes

<!-- hn:section id=private dataClass=local_only -->
- {{private_note}} (example: "Only local models may read this section")
