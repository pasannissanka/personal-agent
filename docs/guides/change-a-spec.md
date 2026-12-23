# Change a spec

How to change a contract (data model, IPC/kernel API, capability manifest, surface spec, protocol) without
drift between Zod, the committed JSON Schema, Rust types and consumers. Coding agents: use the `/spec-change`
skill, which delegates to the `spec-steward` subagent. Rules: C-18, C-14, C-17, C-04, C-28. Decision:
[ADR-0009](../adr/README.md#adr-0009). Background: [11-contracts](../architecture/11-contracts.md).

## Pipeline

```
packages/spec-schema (Zod 4, source of truth)
  → pnpm specs:gen → specs/dist/*.json (JSON Schema 2020-12, committed, validator of record)
                   → crates/hn-specs/src/generated/ (typify output, committed)
  → pnpm specs:check (drift; spec-lint: data classes, fixture layout, reserved domains; schema-compat: version bumps)
```

Generated files are never edited by hand; the edit hook denies it and CI catches drift.

## Classify first

| Change                                              | Version    | Also needed                                                                                    |
| --------------------------------------------------- | ---------- | ---------------------------------------------------------------------------------------------- |
| Additive optional field, new member of an open enum | minor      | new valid fixtures                                                                             |
| Removal, rename, type change, new required field    | major      | upcaster in `specs/migrations/` (or a reason, step 4), old fixtures kept and migrated in tests |
| Tool description or other model-facing text         | (as above) | [change-a-prompt](change-a-prompt.md) too (C-27)                                               |

Unsure? Treat it as major.

## Steps

1. Edit the Zod source in `packages/spec-schema/src/`. It imports only `zod` (C-18). Every field that can hold user
   data declares a data class; there is no default (C-04). Tool names use the grammar constant from `@hn/validate` (C-14).
2. `pnpm specs:gen`. Read the generated diff; it must say what you meant.
3. Fixtures in `specs/fixtures/<spec>/v<N>/`: at least one `valid/` and one `invalid/` case per new rule. Each
   invalid case has an `.expect.json` naming the expected issue. Synthetic values only (C-28).
4. Major: write the upcaster N → N+1 in `specs/migrations/<spec>/v<N+1>.*`, or, until schema 1.0, say
   "No upcaster" and why in the changelog line ([ADR-0035](../adr/README.md#adr-0035)); keep the old fixtures and add a test that migrates them
   (C-17: user data migrates only via lenses).
5. Major: bump the spec version, which is the highest `v<N>` in its fixtures. Always: add a `specs/CHANGELOG.md` line naming
   the spec in backticks. `schema-compat` checks both against `main`.
6. `pnpm specs:check`, `pnpm --filter @hn/spec-schema test`, `cargo test -p hn-specs`.
7. Consumers (host, agentd, clients) that must change get their own task cards unless this card covers them.
8. Commit the source, generated output, fixtures and migration together. Scope `spec-schema` or `specs`.

## Review

- `spec-steward` report: classification, fixture counts, compat result.
- IPC or capability-manifest specs are sensitive paths: `sandbox-reviewer` pass and the PR Security review block.
