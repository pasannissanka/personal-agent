---

id: ADR-0032
title: Exempt draft prompt-surface files from the cassette rule
status: Proposed
date: 2026-12-22
deciders: [maintainer]
source: WS11-P0-03 (issue 73, PR 91), sandbox-reviewer finding on C-27
supersedes: []
constraints: [C-27]
tags: [evals, prompts, guardrails]
decision: No re-recorded cassettes while a prompt-surface file is draft before and after a change.
---

# ADR-0032: Exempt draft prompt-surface files from the cassette rule

## Context

C-27 and [ADR-0026](0026-eval-gating-and-recorded-responses.md) require re-recorded cassettes for any prompt-surface diff. WS11-P0-03 makes `repo-guard prompt-guard` enforce that. No suite has recorded cassettes yet, and every prompt-surface file is `status: draft`. Enforced as written, the rule would fail every prompt change until recording exists, with nothing a contributor could do about it.

## Decision

A prompt-surface change needs no re-recorded cassettes while the file is `status: draft` both before and after the change.

- A new or deleted file is judged on the one side that exists.
- Moving a file out of draft, or back into it, needs cassettes.
- The version and CHANGELOG rules are unchanged; being a draft exempts a file from neither.
- The rest of ADR-0026 stands. This narrows only its "any prompt-surface diff" clause.

## Options considered

| Option                             | Pros                                              | Cons                                         | Why not                              |
| ---------------------------------- | ------------------------------------------------- | -------------------------------------------- | ------------------------------------ |
| Exempt drafts (chosen)             | Prompts can change now; the rule starts by itself | A prompt left in draft avoids the rule       | —                                    |
| Require cassettes for every change | Matches C-27 as first written                     | Blocks all prompt work until recording works | No cassettes exist to re-record      |
| Turn the cassette rule on later    | Simplest check                                    | Relies on someone remembering                | A check that is off protects nothing |

## Consequences

- **Easier:** prompts can be drafted before the eval suites exist.
- **Harder:** `status` now carries weight, so reviewers must question a prompt that is in use but still a draft.
- **Debt accepted:** nothing mechanical stops a draft prompt from being used. The cassette rule has no effect until a file leaves draft.

## Revisit when

The first eval suite records cassettes, or a draft prompt is loaded outside tests.

## Links

[C-27](../../CONSTRAINTS.md#c-27) · [ADR-0026](0026-eval-gating-and-recorded-responses.md) · [change a prompt](../guides/change-a-prompt.md)
