Status: target design (v1) · Implemented: object states and events (`apps/host/src/registry`), queries and surfaces of the app itself; body checks of the other kinds, shadow run and diff card from P4

# 05 — Registry

The app ships **specifications**, not use cases: the core data model, registry object formats, the UI catalog, core tools, and risk and data-class policies. Every domain (day planner, work, social, travel, finance) is a set of **registry objects** that agents author and register at runtime, validated by the host and approved by the user where they raise risk. The registry in the host store is the source of truth; files are only the import, export and authoring codec.

## The 14 kinds

| Plane   | Kind          | Purpose                                                                                                                                   | Validated by                                                        | Activation                                         |
| ------- | ------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | -------------------------------------------------- |
| Harness | `pack`        | Bundle of the kinds below; same on-disk layout as a Claude Code plugin                                                                    | Dependencies, capability diff                                       | Approval if it raises risk or data access          |
| Harness | `agent`       | `AgentDefinition`: prompt, tools, model tier, data clearance, risk ceiling ([02](02-harness.md))                                          | Tool references resolve; no `run_subagent` in generated definitions | Main agent can route to it once active             |
| Harness | `skill`       | Imported or authored skill; `userInvocable: true` replaces slash commands                                                                 | Parser, script manifest                                             | User                                               |
| Harness | `tool`        | Declarative pack tool: `query`, `template` or `composite` (WASM in v2). Covers pack tools only; core and MCP tools are not `tool` objects | Host compiles it; risk = highest step                               | Approval card when risk > read                     |
| Harness | `hook`        | CEL rule at a lifecycle event, evaluated in the host                                                                                      | CEL type-check; may only tighten                                    | User                                               |
| Harness | `permission`  | Allow / ask / deny rules on risk class and tool-name globs                                                                                | Agents may only tighten                                             | User                                               |
| Harness | `mcp_server`  | User-registered MCP server (UI: "connector"): URL or local command, auth, tool allowlist, data class                                      | Handshake, tool snapshot                                            | User                                               |
| Harness | `memory`      | Scoped memory: `HOME.md`, `PACK.md`, `AGENT.md`, `MEMORY.md`                                                                              | Size limits, data-class tags                                        | Instructions by approval; agent notes by the agent |
| Harness | `trigger`     | Cron, entity change or event that starts a named agent or engine                                                                          | Target exists, rate limit                                           | Automatic                                          |
| Data    | `entity_type` | New type or extension of a core type; at least one trait                                                                                  | Schema + trait conformance                                          | Automatic if purely additive                       |
| Data    | `lens`        | Declarative data migration from version N to N+1                                                                                          | Type-check against both schemas                                     | Shadow run, diff shown, user approval              |
| Data    | `query`       | Named query over types and traits; the only read path for surfaces                                                                        | Compiled by the host, index plan checked                            | Automatic                                          |
| Data    | `engine`      | Typed inputs and outputs for a built-in (later WASM) engine                                                                               | Schema pair                                                         | Automatic; WASM needs approval                     |
| Data    | `surface`     | Catalog components bound to queries and commands ([09](09-generated-ui.md))                                                               | Catalog schema + lint                                               | Automatic                                          |

## Object model

- **Lifecycle:** `draft` → `validated` → `shadow` → `active` → `deprecated` → `retired`. The legal moves and the events are in [ADR-0038](../adr/README.md#adr-0038). One version per object is active; a version's content never changes.
- **Identity:** content-addressed, semver-versioned, with provenance (`vendor`, `pack-architect`, `user`).
- **Event-sourced:** every change is an event; rollback re-activates the previous, `deprecated` version.
- **Signed:** packs are signed user data on the node; a pack that fails validation is disabled and never crashes the node ([C-22](../../CONSTRAINTS.md#c-22)).
- **User data never migrates through agent-written code:** only declarative lenses, shadow-run and shown as a diff first ([C-17](../../CONSTRAINTS.md#c-17)).

## The body of an `mcp_server`

The spec `mcp-server` holds the [capability manifest](08-integrations.md#capability-manifest) and, for each tool that the manifest approves, the name, the description and the arguments that the user approved. The descriptions are the server's words and stay untrusted ([C-29](../../CONSTRAINTS.md#c-29)). It names secrets and never holds one ([C-21](../../CONSTRAINTS.md#c-21)).

A server whose approved tools have changed is suspended: it becomes `deprecated`, and the event `registry_object.drifted` after it holds what the server has now. Only the user puts an `mcp_server` in force, also one that was suspended ([C-16](../../CONSTRAINTS.md#c-16)).

## The body of a `query`

The spec `query` holds names, literal values and numbers: no SQL, no expression and no code ([C-15](../../CONSTRAINTS.md#c-15)).

| Part     | Says                                                                                                                                                                 |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `type`   | One core type of record                                                                                                                                              |
| `where`  | At most 8 conditions, all of which must hold, with the ops of the tool `query`. For a time the value can be `{ "today": n }`: the start of the day n days from today |
| `rows`   | The fields to give, an order, and a limit of at most 500 records                                                                                                     |
| `totals` | At most 16 named counts and sums, over every record that meets the conditions, also those above the limit                                                            |

- A query has `rows`, `totals` or both. Its result is one object with the list `rows` and each total under its own name, so a surface points to `/tasks/rows` and `/tasks/count`.
- `resultShape` in `@hn/validate` reads from the spec alone what a query gives. `lintSurface` takes that shape to check the pointers of a surface ([09](09-generated-ui.md)).
- A day begins at midnight in the time zone of the node. "Today" is `start` before `{ "today": 1 }` and `end` after `{ "today": 0 }`, which also finds a night shift that began yesterday.
- An amount of money has no sum yet, because the records can be in several currencies.
- A query takes no arguments yet, and names no `entity_type` that a pack brings.
- hostd reads all records of the type and compares them itself, so no name and no value of a query becomes SQL ([C-21](../../CONSTRAINTS.md#c-21)). A sum that is too large for a number is left out.
- A result has the strictest data class of every record of the type and of every field that the query names. That a record is not in the result says something about it too ([C-04](../../CONSTRAINTS.md#c-04)).

## Surfaces in hostd

- Only the core pack of the app brings queries and surfaces for now. hostd refuses one of any other author or pack, and a local client can add only rules and agents ([ADR-0050](../adr/README.md#adr-0050)).
- A surface comes into force only when `lintSurface` finds nothing against the queries in force. There is no command registry yet, so a surface with a Button is refused.
- `surface.read` checks the surface again, runs its queries at one moment and gives their results to the user's own client. It writes nothing and starts no agent and no model.
- An answer of more than 2 MiB is refused as `too_large`. It is never cut to fit.
- The core pack brings one surface, `today`: the plan blocks of today, the shifts and appointments of today, and the open tasks by due date. It reads records, so it does not matter which pack or person made them. It draws at most 50 blocks, 50 events and 10 tasks, and says how many more there are. Codegen fails when hostd would refuse a query or surface of the pack ([ADR-0056](../adr/README.md#adr-0056)).
- Known gap: `today` does not show a plan block or an appointment without an `end`, because the conditions of a query cannot say "ends later or has no end".

## Activation pipeline

```mermaid
flowchart LR
  A[draft] --> B["validate<br/>(@hn/validate, binding in hostd)"]
  B -- errors --> R["repair hints to author<br/>(pack-architect: ≤2 passes, new version)"]
  R --> A
  B --> C["shadow run<br/>(replay, no side effects)"]
  C --> D["capability diff card<br/>(tools, data access, risk)"]
  D -- approved --> E[active]
  D -- rejected --> F[retired]
```

`@hn/validate` runs as the binding check in hostd and as a pre-flight in agentd. Pack logic is declarative in v1 (rules and CEL expressions); the exact expression language is decided before P4 ([ADR-0028](../adr/README.md#adr-0028), Proposed).

## pack-architect flow

1. Main agent calls `propose_pack` with the user's goal.
2. pack-architect drafts entity types → queries → subagent(s) → pack tools → surfaces → triggers, using **catalog IDs only**. Missing capabilities are listed, never approximated.
3. The validator returns structured errors; pack-architect repairs only those paths.
4. Shadow run, then an approval card on the user's device.

## On-disk pack layout

```
<pack>/
  pack.json               # superset of .claude-plugin/plugin.json; import also accepts Pi package.json
  PACK.md                 # pack-level context (the core pack's is HOME.md, the global context)
  agents/<name>.md        # AgentDefinition: frontmatter + prompt
  skills/<name>/SKILL.md  # Agent Skills format, plus scripts/ references/ assets/
  hooks/hooks.json        # Claude Code event names
  .mcp.json               # mcpServers; secrets only as ${vault:<ref>}, never literals
  tools/  entity-types/  lenses/  queries/  triggers/  permissions/  surfaces/
```

- `packages/pack-format` is the single codec (parse, serialize, round-trip tests). It is a pure library with no `node:`/`bun:` imports; the caller does I/O.
- Untrusted pack and skill files are parsed only inside a jailed `agentd import` worker; the host receives validated JSON ([C-30](../../CONSTRAINTS.md#c-30)).
- The built-in `core` pack is compiled to registry JSON by `pnpm specs:gen` (`apps/host/src/registry/core-pack.json`, `pnpm specs:check` fails when it is out of date); the host loads that trusted JSON and never links `pack-format` ([C-05](../../CONSTRAINTS.md#c-05), [ADR-0016](../adr/README.md#adr-0016)).
- `.mcp.json` literal secrets are rejected by the validator ([C-21](../../CONSTRAINTS.md#c-21)).

## Reference packs

`specs/fixtures/packs/day-planner` and `specs/fixtures/packs/work-todos` are hand-written golden packs. They are test, eval and demo fixtures, never bundled with the app, and installed only by explicit developer or user action. The pack-architect must reproduce each one, validator-equivalent, from its golden intent ([14](14-testing-and-evals.md), [plan/roadmap.md](../plan/roadmap.md)).

Decisions: [ADR-0007](../adr/README.md#adr-0007), [ADR-0008](../adr/README.md#adr-0008), [ADR-0015](../adr/README.md#adr-0015), [ADR-0016](../adr/README.md#adr-0016), [ADR-0028](../adr/README.md#adr-0028) · Constraints: [C-05](../../CONSTRAINTS.md#c-05), [C-11](../../CONSTRAINTS.md#c-11), [C-15](../../CONSTRAINTS.md#c-15), [C-17](../../CONSTRAINTS.md#c-17), [C-21](../../CONSTRAINTS.md#c-21), [C-22](../../CONSTRAINTS.md#c-22), [C-30](../../CONSTRAINTS.md#c-30)
