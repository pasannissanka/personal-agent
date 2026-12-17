---

name: new-adr
description: Draft a new Architecture Decision Record from docs/adr/0000-template.md with the next free number and status Proposed, link it, and regenerate the ADR index. Manual only.
argument-hint: <imperative decision title> [supersedes ADR-NNNN]
allowed-tools: Read, Grep, Glob, Write, Edit, Bash(ls docs/adr*), Bash(node tools/repo-guard/src/main.ts adr-index*), Bash(pnpm docs:check), Bash(git status*), Bash(git diff*)
disable-model-invocation: true
---

# new-adr

Follow `docs/guides/write-an-adr.md`. Index: `docs/adr/README.md` (generated; never edit by hand).

## Steps

1. Next number = highest `docs/adr/NNNN-*.md` + 1. File name `NNNN-<kebab-title>.md`.
2. Copy `docs/adr/0000-template.md`. Fill front matter: `id`, `title` (imperative, from `$ARGUMENTS`),
   `status: Proposed`, today's `date`, `source`, `supersedes`, `constraints` (only existing C-IDs), `tags`.
3. Write Context (≤8 lines, no solution), Decision (sentence 1 is the decision), at least two Options, Consequences,
   Revisit when, Links. One page. Cite only existing ADR numbers and C-IDs.
4. Superseding: in the old ADR change only the status line to `Superseded by ADR-NNNN` (the edit hook asks; the
   human approves). Never rewrite an Accepted ADR's body.
5. If the decision adds or changes an invariant, also follow `docs/guides/add-a-constraint.md`.
6. Link the ADR from the doc or task card that needed it.
7. `node tools/repo-guard/src/main.ts adr-index --write`, then `pnpm docs:check`.
8. Leave the status Proposed. Only the maintainer sets Accepted. Commit scope `adr`.
