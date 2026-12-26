---
id: ADR-0047
title: Limit spending for each 8-hour window and each week, from the costs in the egress log
status: Proposed
date: 2026-12-26
deciders: [maintainer]
source: WS03-P2-01
supersedes: []
constraints: [C-03, C-04, C-12, C-21, C-26]
tags: [egress, budget, providers, security]
decision: The egress log holds the cost of each model request from before it goes out. hostd refuses a paid request once the current 8-hour window has cost maxBudget, or the current week maxWeeklyBudget. Providers come from a file in the data directory that names a vault reference, never a key.
---

# ADR-0047: Limit spending for each 8-hour window and each week, from the costs in the egress log

## Context

[ADR-0045](0045-meter-model-calls-in-the-gateway.md) limits what one run spends, but nothing adds up the runs, so many small ones have no limit together. OQ-14 meant `maxBudget` as an amount for each day. With a daily limit alone, one busy hour in the morning uses up the whole day, and nothing says what a week can cost. hostd also has no configuration for cloud providers: where they are, and which key each one gets.

## Decision

A paid request must fit in two limits, both in USD, which count all runs together.

- **Window.** It opens with a paid request when none is open, and ends exactly 8 hours later. `maxBudget` of the model routing is now the amount for one window. Nothing resets on a timer: the next paid request opens the next window. The length is fixed in the code.
- **Week.** From Monday 00:00 on the machine's own clock and time zone. `maxWeeklyBudget` is a new optional field of the model routing.
- **Refusal.** 402 with the code `egress.window_limit` or `egress.weekly_limit`. The run loses no turn, and no window opens. A tier without a price, as the local one, goes on. A limit without an amount allows no paid request.
- **Cost of a request.** Its row in the egress log, written before it goes out, holds the start of its window and a first cost: one token for each byte sent. The final cost of ADR-0045 replaces that. When hostd stops in between, the first one stays. So both limits hold across a restart.
- **Providers** are in `model-providers.json` in the data directory: a name, as in the routing, with `url` and `secretRef`. The address is https with a host name, spelled exactly as it is called. The reference begins with `provider/`, so no provider can get a connector's token, and a key in its place is refused. One wrong entry refuses the whole file; hostd then runs with the local tier only and logs `egress.bad_providers`.

## Options considered

| Option                                                 | Pros                                                                | Cons                                                         | Why not                                               |
| ------------------------------------------------------ | ------------------------------------------------------------------- | ------------------------------------------------------------ | ----------------------------------------------------- |
| Window and week (chosen)                               | One busy session cannot use up the week, and the week caps the bill | Two amounts to set                                           | —                                                     |
| One limit for each calendar day                        | One amount                                                          | One session can use up the day; no cap on a week or month    | The user asked for windows                            |
| A sliding window over the last 8 hours                 | No sudden reset                                                     | The budget comes back in small parts, so nobody can say when | Hard to explain                                       |
| Windows at fixed hours, such as 00:00, 08:00 and 16:00 | Nothing to store                                                    | A session across the border gets two budgets                 | Weaker for the same amount                            |
| A week that opens with its first request               | Same rule for both                                                  | Its day of reset moves from week to week                     | A fixed day is easier to plan with                    |
| A table with totals                                    | The sum is one row                                                  | A crash loses the open requests                              | It can disagree with the log                          |
| Providers in the model routing                         | One file                                                            | agentd gets the routing                                      | agentd has no use for an address or a vault reference |

## Consequences

- **Easier:** the user sees when the budget comes back, and the log shows what each request cost.
- **Harder:** a week can hold 21 windows, so only `maxWeeklyBudget` caps the bill. Close to a limit, a request can be refused because of the first cost of one that is still open.
- **Debt accepted:** the final cost is known only afterwards, so the requests that are open together can exceed a limit once. After a crash, the answer of an open request is not counted. If the final cost cannot be stored, the first one stays. A change of the clock or the time zone can start another window or week.
- **Debt accepted:** a request that agentd stops costs only the bytes that passed (ADR-0045), but the provider can bill the answer that it went on to write. A compromised agentd can repeat that until its turns are used up. So neither is a hard limit against it: set a limit with the provider too.
- **Debt accepted:** whoever can write in the data directory can send a provider's key to another address. That is the owner; no child can.
- **Follow-up:** WS02-P2-03 asks for both amounts, writes the files and stores the key. Showing what is left, and when it comes back, needs a card. Whoever limits the size of the egress log must keep the current week.

## Revisit when

A provider bills in something other than tokens, or the user wants another length for the window or a limit for each provider.

## Links

[07-sandbox-and-egress](../architecture/07-sandbox-and-egress.md) · [ADR-0018](0018-egress-gateway-and-taint.md) · [ADR-0025](0025-model-tiers-and-routing-config.md) · [ADR-0037](0037-vault-key-in-keychain.md) · [ADR-0045](0045-meter-model-calls-in-the-gateway.md)
