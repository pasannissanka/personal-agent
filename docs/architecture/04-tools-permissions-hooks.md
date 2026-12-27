Status: target design (v1) · Implemented: permission rules and run scopes (`apps/host/src/harness/permissions`), the user's own rules (`apps/host/src/registry`, `hn rules`), running of built-in hooks (`apps/host/src/harness/hooks`), approvals (`apps/host/src/harness/approvals`), questions of a run (`apps/host/src/harness/questions`), dispatch and run handles (`apps/host/src/harness/dispatch`), the core tools `memory`, `query`, `get_entity`, `propose`, `solve`, `ask_user` and `run_subagent` (`apps/host/src/mcp/server`)

# 04 — Tools, permissions and hooks

All agents draw from **one tool registry**; each gets an allowlisted subset. Agents cannot create capabilities mid-run: the only custom tools are declarative composites authored when a pack is built and approved by the user ([C-15](../../CONSTRAINTS.md#c-15)). Memory files guide the model; enforcement lives in permission rules and hooks evaluated in the host, so a compromised runtime cannot skip them ([C-12](../../CONSTRAINTS.md#c-12)).

## Tool tiers and name grammar

| Tier       | Name pattern            | Defined by                             | Runs in                        | Example                            |
| ---------- | ----------------------- | -------------------------------------- | ------------------------------ | ---------------------------------- |
| Core tools | bare `snake_case`       | Shipped with the app                   | Host (and `engined`)           | `query`, `propose`, `run_subagent` |
| MCP tools  | `mcp__<server>__<tool>` | The user, by adding a connector        | Host (the only MCP client)     | `mcp__notion__search`              |
| Pack tools | `pack__<pack>__<name>`  | pack-architect, approved with the pack | Host (declarative interpreter) | `pack__fitness__weekly_volume`     |

- Every name matches `^[a-zA-Z0-9_-]{1,64}$`. IDs (server, pack, tool) may not contain `__`. Over-long MCP names get a short hash suffix; a pack tool with an over-long name is refused ([ADR-0038](../adr/README.md#adr-0038)). The grammar is defined once in `@hn/spec-schema` (`TOOL_NAME_GRAMMAR`, emitted as the `tool-name` schema) and re-exported by `@hn/validate` with `parseToolName` ([C-14](../../CONSTRAINTS.md#c-14)).
- MCP tools load on demand through **tool search**, not all at once.
- Tool schemas shown to models are generated from Zod (`spec-schema` → `specs/dist`), never hand-written ([11](11-contracts.md)).

## Core tools

| Tool               | What it does                                                                    | Risk                     |
| ------------------ | ------------------------------------------------------------------------------- | ------------------------ |
| `query`            | Filter and order entities of one type (200 rows max, paged)                     | read                     |
| `get_entity`       | Fetch one record by ID                                                          | read                     |
| `search`           | Hybrid text and vector search ([03](03-context-and-memory.md))                  | read                     |
| `propose`          | Submit a typed Proposal (plan blocks, tasks, drafts, budget changes)            | the proposal's own risk  |
| `solve`            | Run a deterministic engine (schedule, budget, routing)                          | read                     |
| `memory`           | View or edit memory files; writes limited to the caller's own scope             | draft                    |
| `skill`            | Load a skill body or resource (progressive disclosure)                          | read                     |
| `run_skill_script` | Run an approved skill script in a sibling sandbox (v1.1)                        | per the skill's manifest |
| `ask_user`         | Ask the user a question with optional choices                                   | read                     |
| `run_subagent`     | Spawn a subagent with a brief and record IDs; returns Proposal + summary        | read; main agent only    |
| `propose_pack`     | Ask the pack-architect for a new pack draft                                     | approval card            |
| `catalog_search`   | Search the registry catalog of installed and available objects (pack-architect) | read                     |
| `catalog_get`      | Fetch one catalog entry with its schema (pack-architect)                        | read                     |
| `validate_pack`    | Validate a pack draft against the specs and permission rules (pack-architect)   | read                     |

This table and the `CoreToolName` enum in `packages/spec-schema` list the same names; a test keeps them in step. Scheduling is the `solve` tool with the schedule engine; there is no `schedule` or `render_surface` core tool ([OQ-10](../plan/open-questions.md#maintainer-answers-2026-12-18)).

The `node` MCP server is the host's tool table behind Dispatch. A call reaches it as `tool.call` on the child's one socket ([ADR-0042](../adr/README.md#adr-0042)) and `run.start` lists the tools of a run with their descriptions and argument schemas ([ADR-0044](../adr/README.md#adr-0044)), so agentd needs no MCP transport. The arguments of each tool are a spec, `tool-args-<name>`. A tool that is not built yet is not in the table, and a call to it is denied.

- `memory` answers with the class of the notes it shows. Its result is trusted while every note in it is active ([ADR-0043](../adr/README.md#adr-0043)).
- `query` and `get_entity` read the records that are up to the run's clearance and that its model may see too.
  - A record above that limit is gone before any condition, order, page or cursor is worked out. A field above it is left out, and a condition or an order on it is refused, because the hits would tell its value ([C-04](../../CONSTRAINTS.md#c-04)). The answer then has `left_out: "above_clearance"`, whatever is stored: it says what a run with this limit never gets, not that something was found. `get_entity` answers `not_found` for a hidden, a deleted and an unknown id alike.
  - The class of a query result covers every visible record of the type, the fields in the answer and the fields that it was asked about, also when nothing matches. The result is trusted while no record in it is `untrusted`.
  - A page holds at most 64 KiB of records. A larger record is a page of its own; the store takes none over 256 KiB. Without `order_by`, the newest id comes first, and that also settles ties. A cursor is good for the same run and question, until the list of hits changes or hostd restarts. After that the answer is `bad_cursor`, and the query starts again.
  - hostd reads all records of the type and compares them itself, so nothing from the model becomes SQL. Indexes come when a type grows too large for that. Until then the time that a call takes also depends on how many hidden records there are and how large they are.
  - `provenance` is not in a record: it is the host's own bookkeeping.
- `propose` changes records, and only after the user's yes ([ADR-0051](../adr/README.md#adr-0051)).
  - hostd checks everything before it asks: the spec, every id in the Proposal, and what the event log would refuse. A hidden, a deleted and an unknown id all give `not_found`. The answer names the change that is wrong, counted from 0.
  - It asks every time, also when a rule allows the call, because there is no undo yet. A rule can still deny it.
  - hostd sets the risk: `irreversible` with a deletion, `reversible` without. A `transaction` or a `booking` is `money`, so it is denied ([C-13](../../CONSTRAINTS.md#c-13)). A new document is refused, because only hostd says where its text is.
  - The yes holds for the exact Proposal and for the records that it names as they were. When one has changed since, the answer is `stale` and nothing changes. All changes are written in one transaction, or none.
  - A new record is at least as private as what the run has seen ([C-04](../../CONSTRAINTS.md#c-04)). It is `untrusted` when the run may have read untrusted text ([C-19](../../CONSTRAINTS.md#c-19)). The yes changes neither.
  - `hn approvals` shows each change with the old and the new value, and marks the words of the agent.
- `solve` finds times and writes nothing: a plan reaches the calendar only through `propose` ([ADR-0021](../adr/README.md#adr-0021)).
  - hostd builds the `solve-request` from the records that the call names. Dates become minutes, and ids are made up for the request, so engined gets nothing that the user wrote. Fixed records are rounded outward, the window and the spans of a task inward.
  - A hidden, a deleted and an unknown id all give `not_found`. A record that repeats is refused with `repeats`, because hostd cannot tell its other times.
  - engined runs in its jail for one request, one at a time, for at most 60 seconds and 256 KiB of answer. Four more calls can wait.
  - engined is not trusted: hostd checks the whole plan and each reason against the request. A wrong, late or oversized answer is a failure and never a plan. That there is no plan, or no better one, is engined's word. Of a conflict hostd checks only that it names records and rules of the request, with a required task among them.
  - The result has the strictest class of the records that it came from, and is trusted while none of them is `untrusted`.
- `run_subagent` waits until the subagent's run is over. The summary comes back with the last data-class mark of that run and is never trusted. An agent whose clearance is below what the caller has seen does not start, because the brief can carry it ([C-04](../../CONSTRAINTS.md#c-04)). A Proposal is not passed on until there is an `outputSchema` to check it. A run has at most 8 subagents at a time and shares its limit of 8 open approvals and questions with them. When the caller is resumed under a new handle, or hostd restarts, a summary that it still waited for is lost.
- `ask_user` stops the run as an approval does, also over a restart of hostd, until a local client answers ([ADR-0050](../adr/README.md#adr-0050)). The answer is the result of the call.
  - What the user typed is their own text: `pseudonymizable` and trusted. Any other text is `local_only` and untrusted. A choice changes neither the class nor the trust of the run, because the run wrote it itself ([C-04](../../CONSTRAINTS.md#c-04), [C-19](../../CONSTRAINTS.md#c-19)). A run that may not see what the user types cannot ask, and an answer above what its model may see does not reach it: the call fails with `above_clearance`.
  - A question has its own table and events, and neither list knows the ids of the other. So an answer never approves a call, whatever it says ([C-13](../../CONSTRAINTS.md#c-13)). A rule that says `ask` for `ask_user` adds nothing, because the user is asked anyway; a `deny` refuses the question.
  - A client of contract 1.0 cannot answer. It hears that its run failed with `local.client_too_old`, while the run waits for a newer client.

## Generated capabilities

| Kind                                                                    | v1                                                                                                                                                              | v2                                                            |
| ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Composite pack tool (named query, template, or chain of existing tools) | Yes: authored by pack-architect, validated by the host; risk = highest of its steps; each step re-checked on every call; approval card when derived risk > read | Same                                                          |
| Skill with instructions only                                            | Yes, after an approval card showing the diff                                                                                                                    | Same                                                          |
| Skill with scripts                                                      | v1.1: pure computation, sandboxed, no network or sockets; counts as read                                                                                        | May call core tools through the host under the caller's grant |
| WASM tool                                                               | No                                                                                                                                                              | Yes, no capabilities, fuel and memory limits                  |
| General "run code over tools" tool                                      | No                                                                                                                                                              | Trial at most                                                 |
| Model invents a tool schema during a run                                | Never                                                                                                                                                           | Never                                                         |

## Risk classes

Every action has a risk class; approval rules attach to the class, not the pack, so new packs inherit them.

| Class        | Examples                                        | Default rule                                                                                                                |
| ------------ | ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| read         | Fetch calendar, read roster, list posts         | Allowed within the pack's declared sources                                                                                  |
| draft        | Reply draft, post draft, itinerary draft        | Allowed; shown in the pack screen                                                                                           |
| reversible   | Move a plan block, add a calendar event         | Applied with 10-second undo, or approval for external systems. Until there is an undo, `propose` always asks                |
| irreversible | Publish a post, send an email, accept a meeting | One-tap approval in the Approvals inbox, every time                                                                         |
| money        | Payments, bookings, transfers                   | Never automated: prepared by the assistant, completed by the user in the provider's app ([C-13](../../CONSTRAINTS.md#c-13)) |

The command registry, not a surface spec, sets each surface action's risk class. MCP tools take risk from the connector's capability manifest (default plus per-tool overrides; [08](08-integrations.md)).

Data classes (`local_only`, `pseudonymizable`, `shareable`) are defined in [design/privacy.md](../design/privacy.md).

## Permission rules

- `permission` registry objects: **allow / ask / deny** keyed on risk class and tool-name globs.
- Body: `{ rules: [{ effect, tools?, risk? }] }`. A rule applies when every selector it has matches. A tool selector is a full name or a prefix ending in `*`.
- The strictest of the default and every matching rule wins, whoever wrote the rule. So agents and packs can only **tighten** ([C-12](../../CONSTRAINTS.md#c-12)), and until there is a design for it, so can the user: an `allow` rule does not loosen a default.
- Without a matching rule, the default of the risk class applies. A reversible MCP call needs approval, because the host cannot undo it.
- A rule that the host cannot read denies every call, because it may have been a `deny`.
- The registry puts a `permission` object in force only when its body has 1 to 64 rules of this shape, with at most 256 tool selectors in all and no risk class twice in a rule, and each selector can match a tool name.
- The user adds, replaces and retires their own rules with `hn rules` ([ADR-0050](../adr/README.md#adr-0050)). Replacing or retiring one can drop a `deny`, so hostd first says which tools and risk classes get a looser or a stricter answer, and `hn` asks. It applies only the change that this answer was about. Each step of a pack tool counts as a call of its own there. No agent has a tool or a request for this.
- A call above the run's risk ceiling is denied, not sent to Approvals. Money is always denied ([C-13](../../CONSTRAINTS.md#c-13)).
- Outcome `ask` pauses the run; the host persists the pause state and posts an Approvals card.
- **Approvals are bound to the exact call**: a hash of tool name and canonical arguments. An approved call cannot be swapped for another ([C-13](../../CONSTRAINTS.md#c-13)). When the tool's risk class has changed since, the user is asked again too. An approval is used up before its call runs, so after a crash the user is asked again ([ADR-0039](../adr/README.md#adr-0039)).

## Hooks

- Lifecycle events (Claude Code names): `SessionStart`, `PreToolUse`, `PostToolUse`, `SubagentStart`, `SubagentStop`, `PreCompact`, `Stop`. `harness-core/hooks` only **emits** them.
- Enforcement hooks are `hook` registry objects: declarative **CEL** rules evaluated **only in hostd**. They may only tighten, and they **fail closed**: an evaluation error blocks the call ([C-12](../../CONSTRAINTS.md#c-12)).
- Until CEL hooks arrive in P4 ([ADR-0028](../adr/README.md#adr-0028)), only hooks built into the host run. There are none yet.
- The strictest of the permission decision and every hook wins. A hook can ask for approval only at `PreToolUse`; at any other event that counts as a denial, because what happened cannot wait.
- Packs ship hooks as `hooks/hooks.json` using the same event names.

## Per-run scope

The host mints a scope for each run and checks it on every call ([C-10](../../CONSTRAINTS.md#c-10), [C-11](../../CONSTRAINTS.md#c-11)):

| Field          | Source                                                                                                  | Narrowing rule |
| -------------- | ------------------------------------------------------------------------------------------------------- | -------------- |
| tools          | `AgentDefinition.tools` minus `disallowedTools`, intersected with user grants and skill `allowed-tools` | child ⊆ parent |
| data clearance | `AgentDefinition.dataClearance`                                                                         | child ≤ parent |
| risk ceiling   | `AgentDefinition.riskCeiling`                                                                           | child ≤ parent |
| budget         | `maxBudget`, `maxTurns`                                                                                 | child ≤ parent |
| spawn depth    | `maxSpawnDepth` = 1                                                                                     | host ceiling 2 |

- A handle belongs to the connection it was minted for. Pausing or cancelling a run stops its calls, resuming gives it a new handle, and a run ends with its parent. A result that arrives after the run ended or got a new handle is withheld.
- A run may make a call while its turns and budget are not exceeded. What a subagent spends also counts against its parent.
- A pack tool is checked as itself and once more for each step, so a rule against a step also stops the pack tool.
- A run has at most 8 open approvals and questions together.
- When a call has run, a problem with its result is answered as `failed`, never as `denied`, or the model could repeat a write.

## Taint tracking

- The host records the **highest data class each run has seen** and blocks egress that class does not allow ([C-04](../../CONSTRAINTS.md#c-04)).
- Every MCP tool result is tainted: it goes through the quarantined reader or is fenced as untrusted input, never treated as instructions ([C-29](../../CONSTRAINTS.md#c-29)).
- A run that read outside content can only write candidate memory ([C-19](../../CONSTRAINTS.md#c-19)).

## Residual risk

All subagent runs share the `agentd` process; a code-execution bug there exposes every active run's scope. General code execution therefore stays out of v1 ([01](01-trust-zones-and-processes.md)).

Decisions: [ADR-0001](../adr/README.md#adr-0001), [ADR-0015](../adr/README.md#adr-0015), [ADR-0018](../adr/README.md#adr-0018), [ADR-0019](../adr/README.md#adr-0019) · Constraints: [C-04](../../CONSTRAINTS.md#c-04), [C-10](../../CONSTRAINTS.md#c-10), [C-11](../../CONSTRAINTS.md#c-11), [C-12](../../CONSTRAINTS.md#c-12), [C-13](../../CONSTRAINTS.md#c-13), [C-14](../../CONSTRAINTS.md#c-14), [C-15](../../CONSTRAINTS.md#c-15), [C-19](../../CONSTRAINTS.md#c-19), [C-29](../../CONSTRAINTS.md#c-29)
