---
id: ADR-0047
title: Keep each model request's cost in the egress log, and refuse paid requests over the day's limit
status: Proposed
date: 2026-12-26
deciders: [maintainer]
source: WS03-P2-01
supersedes: []
constraints: [C-03, C-04, C-21, C-26]
tags: [egress, budget, providers, security]
decision: The egress log holds the cost of each model request from before it goes out. hostd refuses a paid request once the costs of the local day reach maxBudget. Providers come from a file in the data directory that names a vault reference, never a key.
---

# ADR-0047: Keep each model request's cost in the egress log, and refuse paid requests over the day's limit

## Context

[ADR-0045](0045-meter-model-calls-in-the-gateway.md) limits what one run spends, but nothing adds up a day, so many small runs have no limit together. `maxBudget` in the routing is that limit (OQ-14). hostd also has no configuration for cloud providers: where they are, and which key each one gets.

## Decision

The egress log is also the record of what was spent.

- **Cost of a request.** The row that is written before a request goes out holds a first cost: one token for each byte sent. The final cost of ADR-0045 replaces it. When hostd stops in between, the first one stays.
- **Limit.** A paid request gets 402 with the code `egress.daily_limit` when the costs of all runs since local midnight have reached `maxBudget`. The run loses no turn. A tier without a price, as the local one, goes on.
- **Day.** The calendar day of the machine's own clock and time zone, by the time when the request began.
- **Providers** are in `model-providers.json` in the data directory: a name, as in the routing, with `url` and `secretRef`. The address is https with a host name, spelled exactly as it is called. The reference begins with `provider/`, so no provider can get a connector's token, and a key in its place is refused. One wrong entry refuses the whole file; hostd then runs with the local tier only and logs `egress.bad_providers`.

## Options considered

| Option                              | Pros                                                              | Cons                                                  | Why not                                               |
| ----------------------------------- | ----------------------------------------------------------------- | ----------------------------------------------------- | ----------------------------------------------------- |
| Cost in the egress log (chosen)     | No request without a cost, also after a crash; one write for both | The log must keep the rows of the current day         | —                                                     |
| A table with one total for each day | The sum is one row                                                | A crash loses the open requests; two records to agree | It can disagree with the log                          |
| Add up `spent` of the runs          | Nothing to store                                                  | A run can last for days, and parents hold child costs | Does not say what was spent on which day              |
| Providers in the model routing      | One file                                                          | agentd gets the routing                               | agentd has no use for an address or a vault reference |
| UTC day                             | Same everywhere                                                   | The limit starts again in the middle of a user's day  | The limit is the user's                               |

## Consequences

- **Easier:** the limit holds across restarts, and the log shows what each request cost.
- **Harder:** close to the limit, a request can be refused because of the first cost of one that is still open.
- **Debt accepted:** the final cost is known only afterwards, so the requests that are open together can exceed the limit once. After a crash, the answer of an open request is not counted. If the final cost cannot be stored, the first one stays. A change of the clock or the time zone can start another day.
- **Debt accepted:** a request that agentd stops costs only the bytes that passed (ADR-0045), but the provider can bill the answer that it went on to write. A compromised agentd can repeat that until its turns are used up. So `maxBudget` is not a hard limit against it: set a limit with the provider too.
- **Debt accepted:** whoever can write in the data directory can send a provider's key to another address. That is the owner; no child can.
- **Follow-up:** WS02-P2-03 writes the file and stores the key. Whoever limits the size of the egress log must keep the current day.

## Revisit when

A provider bills in something other than tokens, or the user wants a limit for a month or for each provider.

## Links

[07-sandbox-and-egress](../architecture/07-sandbox-and-egress.md) · [ADR-0018](0018-egress-gateway-and-taint.md) · [ADR-0025](0025-model-tiers-and-routing-config.md) · [ADR-0037](0037-vault-key-in-keychain.md) · [ADR-0045](0045-meter-model-calls-in-the-gateway.md)
