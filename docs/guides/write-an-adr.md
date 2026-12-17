# Write an ADR

Architecture Decision Records explain why the system is shaped the way it is. Format: compact MADR,
[template](../adr/0000-template.md). Index: [docs/adr/README.md](../adr/README.md) (generated). Coding agents: use
the `/new-adr` skill.

## When an ADR is required

- The change is hard to reverse (runtime, storage, wire format, license, release channel).
- It crosses a trust boundary or changes what a zone may import or reach.
- It changes a contract or a dependency rule, or adds a host dependency.
- It adds, removes, weakens or renumbers a constraint, or swaps a constraint's enforcer
  ([add-a-constraint](add-a-constraint.md)).

Not required: tightening an existing check, internal refactors within one package, a new test.

## Steps

1. Next number = highest existing `NNNN` + 1. File `docs/adr/NNNN-<kebab-title>.md`.
2. Copy the template. Title is the decision, imperative ("Use X for Y"). `status: Proposed`, today's date,
   `source` (doc section, issue or PR), `constraints` (existing C-IDs only), `supersedes`.
3. **Context:** ≤8 lines of forces; no solution. **Decision:** the first sentence is the decision, then ≤5 bullets.
   **Options:** at least two, each with why not. **Consequences:** easier, harder, debt accepted, follow-up task IDs.
   **Revisit when:** an observable trigger. Aim for one page.
4. Link the ADR from the architecture doc, task card or constraint that needed it.
5. Regenerate the index: `node tools/repo-guard/src/main.ts adr-index --write`. Never edit `docs/adr/README.md` by hand.
6. `pnpm docs:check`. Commit with scope `adr`.

## Lifecycle

| Status                 | Who sets it           | Notes                                                                                                    |
| ---------------------- | --------------------- | -------------------------------------------------------------------------------------------------------- |
| Proposed               | author                | may be edited freely; gated decisions (spikes) carry their go/no-go criteria here before evidence exists |
| Accepted               | maintainer            | body is immutable from now on                                                                            |
| Rejected               | maintainer            | kept for the record                                                                                      |
| Superseded by ADR-NNNN | author of the new ADR | the only edit allowed to an Accepted ADR; the edit hook asks                                             |
| Deprecated             | maintainer            | no replacement                                                                                           |

Never rewrite an Accepted ADR. Write a new one that supersedes it.
