Status: target design (v1) · Implemented: — (stub)

# 11 — Contracts

Every contract (data model, registry objects, surfaces, IPC, client protocol, routing config) is written **once in Zod 4** and emitted as **committed JSON Schema 2020-12**, which is the validator of record for both TypeScript and Rust.

## Pipeline

```mermaid
flowchart LR
  Z["packages/spec-schema<br/>Zod 4 sources"] -- "pnpm specs:gen" --> J["specs/dist/**/*.schema.json<br/>JSON Schema 2020-12 (committed)"]
  J -- "typify (tools/codegen)" --> R["crates/hn-specs/src/generated/<br/>Rust types (committed)"]
  Z -- "z.infer" --> T["TypeScript types<br/>(no generated TS)"]
  J --> V["@hn/validate<br/>(host binding, agentd pre-flight)"]
```

1. Write or change the contract in Zod 4 under `packages/spec-schema`. It imports only `zod` ([C-18](../../CONSTRAINTS.md#c-18)).
2. `pnpm specs:gen` emits JSON Schema into `specs/dist` and Rust types through typify into `crates/hn-specs/src/generated/`. Both outputs are committed; there is no `build.rs`.
3. TypeScript consumers use `z.infer`; there are no generated TS type files.
4. `pnpm specs:check` (part of `pnpm verify`) fails if generated files drift, if a schema uses constructs that generate badly (such as unrestricted `anyOf`), or if a change breaks compatibility without a version bump and a migration.

`specs/dist` and `crates/hn-specs/src/generated/` are written only by `specs:gen`; hand edits are blocked by hooks and CI ([C-18](../../CONSTRAINTS.md#c-18)). Procedure: [guides/change-a-spec.md](../guides/change-a-spec.md).

## Contract modules (`packages/spec-schema`)

| Module                                                                                                             | Covers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| data model                                                                                                         | Core entities, traits, event, provenance, data class                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| pack, agent, tool, hook, permission, mcp_server, memory, skill, trigger, engine, entity_type, lens, query, surface | The 14 registry kinds ([05](05-registry.md))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| catalog                                                                                                            | `homenode.core@1` components: `surface-component`, `ui-catalog-entry`; a whole surface: `surface` ([09](09-generated-ui.md)); what it reads: `query` ([05](05-registry.md#the-body-of-a-query))                                                                                                                                                                                                                                                                                                                                                                                                    |
| capability                                                                                                         | Connector capability manifest, device capabilities ([08](08-integrations.md))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ipc                                                                                                                | agentd ↔ host kernel API, run-scope handles ([01](01-trust-zones-and-processes.md))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| local                                                                                                              | Local clients ↔ hostd: `local-request`, `local-response`, `local-event`, with `LOCAL_VERSION` and `LOCAL_SINCE`, which names the requests, events and fields that a later minor version brought, also fields of the items of a list ([ADR-0046](../adr/README.md#adr-0046), [ADR-0050](../adr/README.md#adr-0050)). A provider's key passes only one way, in `setup.apply` ([ADR-0055](../adr/README.md#adr-0055)). Since 1.5 a client can preview, add, approve and remove connectors and sign in to them; their secrets pass only one way too, and a server's words stand only in `server_words` |
| solver                                                                                                             | hostd ↔ engined: `solve-request`, `solve-result`; whole minutes and ids, no text of the user ([ADR-0021](../adr/README.md#adr-0021))                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| protocol                                                                                                           | Node ↔ client wire types, bundle, commands ([10](10-transport-and-sync.md))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| routing                                                                                                            | `ModelRouting` (host-owned config, [02](02-harness.md))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| tools                                                                                                              | `CoreToolName` enum and core-tool argument/result schemas ([04](04-tools-permissions-hooks.md))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

## `specs/` layout (`@hn/specs`)

```
specs/
  dist/            # generated JSON Schema 2020-12 (committed; validator of record)
  fixtures/        # per spec version: valid/ and invalid/ examples; protocol (Noise) vectors;
                   #   IPC recordings; packs/{day-planner,work-todos} reference packs
  migrations/      # upcasters from version N to N+1
  CHANGELOG.md
```

Consumers import via the package (`@hn/specs/...`), never by relative path.

## Rules for contract authors

- Every new field that can hold user data declares a **data class**; there is no default.
- Tool schemas shown to models are generated from these Zod sources, never hand-written.
- All model output is validated with the generated validator; never `JSON.parse` plus a cast.
- Tool names are validated with `validateToolName` from `@hn/validate`: the grammar, then whether the tool exists ([C-14](../../CONSTRAINTS.md#c-14)).
- A schema that arrives at run time (an `entity_type` object) goes through `validateDataClasses`, since `spec-lint` sees only `specs/dist`.
- Contract changes that alter the prompt surface (tool descriptions) also follow [guides/change-a-prompt.md](../guides/change-a-prompt.md) ([C-27](../../CONSTRAINTS.md#c-27)).

## Compatibility and versioning

| Change                                                     | Required                                                                                                                                                      |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Additive, optional field or new enum member in an open set | Minor bump; new valid fixtures                                                                                                                                |
| Field removal, rename, type change, new required field     | Major bump; upcaster in `specs/migrations/`, or a changelog reason until 1.0 ([ADR-0035](../adr/README.md#adr-0035)); old fixtures kept and migrated in tests |
| Catalog                                                    | Add-only (semver); never remove a component within a major                                                                                                    |
| User data in packs                                         | Through `lens` objects, not spec migrations ([C-17](../../CONSTRAINTS.md#c-17))                                                                               |

`tools/spec-lint` runs in `pnpm specs:check` and enforces data classes on every field ([C-04](../../CONSTRAINTS.md#c-04)), the fixture layout and reserved-domain-only fixture data ([C-28](../../CONSTRAINTS.md#c-28)). `tools/schema-compat check` runs there too. It compares `specs/dist` with the commit where the branch left `main` and labels each change breaking or additive; what it does not recognise is breaking, and so is a loosened data class. Spec versions are whole numbers (`v<N>`), so a minor bump is a changelog line only. A breaking change needs a new version, its old fixtures, and an upcaster or a changelog line that says "No upcaster" and why; that exception ends with schema 1.0 ([ADR-0035](../adr/README.md#adr-0035)).

## Contract tests

- **Schema conformance:** every fixture of a spec's latest version validates (valid) or fails (invalid) in both TypeScript (`packages/validate/src/conformance.test.ts`, against the Zod source) and Rust (`crates/hn-specs/tests/fixtures.rs`, against the typify types; `KNOWN_TYPIFY_GAPS` lists the invalid cases typify cannot reject).
- **IPC contract:** cassettes (spec `ipc-cassette`, in `specs/fixtures/ipc-cassette/`) drive both the real host and the fake host in `@hn/testkit`. A replay binds each host-made value (handle, run id, approval id, call hash) when it first appears, then expects the same one. They are `authored` until `hostd` can record them. A valid cassette proves shape and pairing only, not that handles or approvals are checked.
- **Protocol vectors:** node-to-client Noise and bundle vectors.

Decisions: [ADR-0009](../adr/README.md#adr-0009), [ADR-0004](../adr/README.md#adr-0004) · Constraints: [C-14](../../CONSTRAINTS.md#c-14), [C-17](../../CONSTRAINTS.md#c-17), [C-18](../../CONSTRAINTS.md#c-18), [C-27](../../CONSTRAINTS.md#c-27)
