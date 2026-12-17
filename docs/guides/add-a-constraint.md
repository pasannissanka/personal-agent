# Add or change a constraint

[CONSTRAINTS.md](../../CONSTRAINTS.md) lists the invariants the security model depends on. A rule with no check
is a wish: every constraint names the check that enforces it, and every check proves it fires. Decision:
[ADR-0031](../adr/README.md#adr-0031). CONSTRAINTS.md is a sensitive path.

## When this guide applies

| Change                                                                   | ADR | Same PR                                           |
| ------------------------------------------------------------------------ | --- | ------------------------------------------------- |
| New constraint                                                           | yes | entry + check + fixture/test that proves it fires |
| Weaken, remove or renumber a constraint                                  | yes | entry + enforcer change                           |
| Swap a constraint's enforcer                                             | yes | both enforcers' changes                           |
| Tighten an enforcer without changing the rule (stricter regex, new test) | no  | the check and its fixture                         |

IDs are contiguous (`C-01` … `C-NN`). Never delete or reuse an ID; retire by marking the entry.

## Steps

1. Write the ADR ([write-an-adr](write-an-adr.md)) and list the new C-ID in its `constraints` field.
2. Add the entry `### C-NN — <title>` with every field: Rule, Why, Enforced by, Status, Sensitive paths, ADR. Add the
   row to the Index table with the same title.
3. Implement the enforcer. Kinds and where they must exist are in CONSTRAINTS.md ("How the file is checked"):
   - `depcruise` rule `C-NN-<slug>` in `.dependency-cruiser.cjs`, with a fixture violation in
     `tools/repo-guard/fixtures/` that must fail;
   - a `repo-guard` subcommand with fixtures (a human edits `tools/repo-guard`);
   - a `test` whose title contains the C-ID, or `it.todo` / `#[ignore]` with that title and `(stub Pn)`;
   - a Biome rule, CI job, workflow or config file.
4. Add the constraint's paths to `.github/sensitive-paths.txt` with the C-ID, then regenerate CODEOWNERS:
   `node tools/repo-guard/src/main.ts codeowners --write`.
5. Add the line `- [C-NN](CONSTRAINTS.md#c-NN) <title>` to the Hard rules list in the root `AGENTS.md`, and cite the
   C-ID in the affected per-package `AGENTS.md` files (no restating).
6. `pnpm guard` (`repo-guard constraints` checks IDs, titles, fields and that every enforcer exists) and `pnpm verify`.
7. PR: Security review block filled, `sandbox-reviewer` or `boundary-reviewer` verdict pasted. Commit scope `repo`.

## Status values

`enforced` (a CI check fails on violation today) · `stub (Pn)` (named, ships as todo, goes live by phase Pn's gate) ·
`review` (only human or subagent review enforces it; an owner closes the gap).
