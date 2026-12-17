---

name: spec-change
description: Change a contract safely - edit the Zod source in packages/spec-schema, regenerate specs/dist and Rust types, add valid and invalid fixtures, check compatibility, bump the version and write an upcaster when breaking. Use for any edit under packages/spec-schema, specs/fixtures or specs/migrations.
argument-hint: <spec or module> <what changes>
allowed-tools: Read, Grep, Glob, Edit, Write, Task, Bash(pnpm specs:gen), Bash(pnpm specs:check), Bash(pnpm guard*), Bash(pnpm --filter _), Bash(cargo test -p hn-specs_), Bash(git diff*), Bash(git status*)
---

# spec-change

Follow `docs/guides/change-a-spec.md`. Rules: C-18, C-14, C-17, C-04, C-28. Decision: ADR-0009.
Delegate the work to the `spec-steward` subagent with `$ARGUMENTS`; this skill checks its result.

## Steps

1. Hand `$ARGUMENTS` to `spec-steward`. It edits the Zod source, runs `pnpm specs:gen`, adds fixtures, bumps the
   version and writes the upcaster for a breaking change.
2. Never edit `specs/dist/**` or `crates/hn-specs/src/generated/**`; the hook denies it. Regenerate instead.
3. Check the steward's report: classification (minor/major), at least one valid and one invalid fixture per new
   rule, `specs/CHANGELOG.md` entry, upcaster and migrated old fixtures if major.
4. Tool descriptions or `specs/fixtures/packs/**` changed: also run `/prompt-change` (C-27).
5. Run `pnpm specs:check` and `pnpm --filter @hn/spec-schema test`; for Rust consumers `cargo test -p hn-specs`.
6. List consumers (host, agentd, client) that need follow-up as separate task cards unless the card covers them.
7. Commit generated output in the same commit as the source change. Scope `spec-schema` or `specs`.
