Status: target design (v1) · Implemented: the kernel's permissions, hooks, approvals and dispatch, subagents with checked answers; the runtime's loop (one run, with pause and resume, and one more try for a typed answer). The rest is a stub

# 02 — Harness

The **harness** is one logical layer split across two processes. The **harness runtime** in `agentd` decides what to do; the **harness kernel** in `hostd` decides whether it may. Vocabulary follows Claude Code ([glossary](../glossary.md)).

| Half            | Process / code                                                                                                         | Responsibilities                                                                                                                                                                    | Never does                                                                                                                  |
| --------------- | ---------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Harness kernel  | `hostd`, `apps/host/src/harness/{dispatch,permissions,hooks,approvals,questions,sessions,memory}`                      | Tool dispatch, permission rules, enforcement hooks, call-bound approvals, run scopes, session store, memory store, context-layer supply (pre-filtered by clearance), taint tracking | Run a model loop; import an agent SDK ([C-05](../../CONSTRAINTS.md#c-05))                                                   |
| Harness runtime | `agentd`, `packages/harness-core` (`loop/`, `context/`, `tools/`, `subagents/`, `hooks/`, `sessions/`), `packages/llm` | Agent loop on the OpenAI Agents SDK, main agent, subagents, context assembly, compaction, emission of lifecycle events, skills loader                                               | Hold secrets, open the DB, enforce policy, reach the network except via the host socket ([C-01](../../CONSTRAINTS.md#c-01)) |

`harness-core` mirrors Pi's `pi-agent-core`; `llm` mirrors Pi's `pi-ai` (providers: local base URL, AI SDK adapter, `ReplayProvider`).

## Anatomy of one tool call

```mermaid
sequenceDiagram
  participant R as agentd (runtime)
  participant K as hostd (kernel)
  participant W as World (DB, MCP, network)
  R->>K: tool.call (run-scope handle, name, args) to the node MCP server
  K->>K: scope check: tool allowlisted, clearance, risk ceiling, budget, depth
  K->>K: permission rule by risk class: allow / ask / deny
  K->>K: PreToolUse hooks (tighten-only, fail closed)
  alt ask
    K-->>R: interruption (run paused, state persisted by host)
    R->>K: run.pause (opaque state)
    Note over K: Approvals inbox approval bound to hash(tool, args)
    K->>R: run.resume (state, decision)
    R->>K: same tool call + approval id, checked again from the top
  end
  K->>W: execute (store, engine, MCP client, egress gateway)
  W-->>K: result + taint label
  K->>K: PostToolUse hooks raise run's data-class high-water mark
  K-->>R: result (untrusted content fenced as data)
```

Small models often send a list, a number or a boolean as text. Where a tool's schema allows no text, agentd turns such text into its value before the call goes out, so hostd, the approval and the history all have the repaired call ([C-13](../../CONSTRAINTS.md#c-13)). It guesses nothing: text that is not JSON of the wanted type stays. When hostd answers `invalid_args`, agentd adds which field is wrong and what the schema wants there, inside the fence.

## Agents

| Agent                            | Defined in                                  | Mode                     | Model tier                        | Purpose                                                                                   |
| -------------------------------- | ------------------------------------------- | ------------------------ | --------------------------------- | ----------------------------------------------------------------------------------------- |
| Main agent (`role: coordinator`) | `packs/core/agents/coordinator.md`          | chat                     | small (local if offline-only)     | Routing, spawning, merging proposals, calling engines, sending risky actions to Approvals |
| pack-architect                   | `packs/core/agents/pack-architect.md`       | proposer                 | large                             | Turns a new goal into a pack draft via `propose_pack`; catalog IDs only                   |
| Subagents                        | `agent` registry objects created at runtime | proposer, chat or worker | per definition (small by default) | Domain work (day planning, work to-dos, fitness, …); return a typed Proposal              |

Only the main agent and pack-architect ship with the app (in the built-in `core` pack). Every domain subagent is authored at runtime, by the pack-architect or the user, and activated through the registry ([05](05-registry.md)).

### Subagent runs

- The main agent spawns a subagent with the `run_subagent` core tool, passing a brief and record IDs.
- A subagent starts **fresh**: L0 + L1 + its own L2 + the task brief (L3). It never receives the main agent's history ([03](03-context-and-memory.md)).
- It returns a typed **Proposal** (plan blocks, tasks, drafts, budget changes) plus a short summary. Only these go back up; its transcript is kept for audit and replay.
- hostd gives the main agent a list of the agents that it may start, with id and description, for each start and resume. The list has the active agents whose run would not be refused: cleared for what the main agent has seen, with an `outputSchema` that exists. An agent whose description is too private for the main agent's model is not in it. A description that is not the vendor's is fenced as data ([C-29](../../CONSTRAINTS.md#c-29)), and all of them count for the mark of the run ([C-04](../../CONSTRAINTS.md#c-04)): with one agent whose description is `local_only`, those with a lower clearance leave the list. A description that a model wrote also marks the run as untrusted ([C-19](../../CONSTRAINTS.md#c-19)). At most 32 are listed, the vendor's first.
- An agent with an `outputSchema` gets that schema after its prompt and hands in one JSON object. hostd checks it. The first wrong answer comes back with what is wrong and where, and the run goes on; the second one ends it (`ANSWER_INVALID`). A `core.TurnResult` may be plain text. So may any answer of the main agent.
- What comes back is untrusted, also when its form is right ([C-19](../../CONSTRAINTS.md#c-19)). A Proposal changes nothing until it goes through `propose` and the user approves it.
- The main agent merges proposals, calls deterministic engines via `solve`, and sends risky actions to the Approvals inbox. Engines decide; LLMs interpret and explain ([ADR-0021](../adr/README.md#adr-0021)).

### Routing

1. **Deterministic first:** triggers and surface actions name their subagent directly (a new roster file goes to day planning; a logged set goes to fitness).
2. **By description:** for free-form requests the main agent selects subagents by their `description`.
3. **Merge:** proposals are combined; engines place time, money and attention; conflicts that no plan satisfies are put to the user as "which rule should relax?".
4. **New goals:** when nothing fits, the main agent calls `propose_pack`. The pack-architect drafts; the validator checks; the user approves on a card. Packs are never created in the middle of answering a request.

### Nesting

| Rule                 | Value                                                                      |
| -------------------- | -------------------------------------------------------------------------- |
| `maxSpawnDepth` (v1) | 1: only the main agent spawns                                              |
| Who may spawn        | A session whose tools include `run_subagent` _and_ whose depth allows it   |
| Host hard ceiling    | 2, reserved for v2 built-in read-only `reader` / `researcher` workers      |
| Grants               | Child data clearance, risk ceiling, budget and tools are always ≤ parent's |
| Validator            | Rejects any generated `AgentDefinition` that lists `run_subagent`          |
| Storage              | `parent_session_id` stored from day one, so depth 2 needs no migration     |

Enforced by [C-11](../../CONSTRAINTS.md#c-11). A subagent does not start when its brief is more private than its clearance, and one of a run on the local tier stays on that tier ([ADR-0045](../adr/README.md#adr-0045)).

## `AgentDefinition`

Markdown with Claude Code-compatible frontmatter (`agents/<name>.md` in a pack); the body is the prompt. Canonical type: `packages/spec-schema` (agent spec).

The file also holds `name`, `pack` and `version`. The pack codec moves them to the registry object, together with who wrote it, so the body does not repeat them. The body is the spec `agent-definition`:

```ts
type AgentDefinition = {
  description: string; // the main agent routes on this
  prompt: string; // Markdown body of agents/<name>.md
  promptClass: "local_only" | "pseudonymizable" | "shareable"; // how private the prompt and the description are
  mode: "proposer" | "chat" | "worker";
  model: "local" | "small" | "large" | "inherit";
  tools: string[]; // core tools by full name, "mcp__strava__*", "pack__fitness__weekly_volume"
  disallowedTools: string[];
  skills?: string[];
  engines?: string[];
  dataClearance: "local_only" | "pseudonymizable" | "shareable";
  riskCeiling: "read" | "draft" | "reversible" | "irreversible"; // money is never automated
  maxTurns: number; // for one run
  maxBudget: number; // USD for one run
  outputSchema?: string; // "core.Proposal" or "core.TurnResult"; without it the answer is plain text
};
```

- `validateAgent` in `@hn/validate` also checks that the tools and the `outputSchema` exist, and that only an agent of the vendor lists `run_subagent`. hostd uses it before an agent comes into force, except for the vendor's, which name tools that are not built yet. At most one agent of an id is in force in all packs. The user adds, replaces and removes their own with `hn agents` ([ADR-0050](../adr/README.md#adr-0050)): hostd says what the agent may do, `hn` also shows its prompt, and asks.
- `outputSchema` names a spec that ships with the app. hostd checks the answer of a subagent with `validateOutput` ([ADR-0049](../adr/README.md#adr-0049)). A `core.Proposal` is a summary and a list of changes to core entities, each with a reason and the ids it rests on. A `core.TurnResult` is the text for the user and the ids it rests on.
- Triggers are not fields: a `trigger` registry object points at its agent.
- The host sends the definition with every `run.start` and `run.resume`, from the active registry object. A paused run ends when that object has changed ([ADR-0044](../adr/README.md#adr-0044)).
- A prompt counts for the run's data-class mark ([C-04](../../CONSTRAINTS.md#c-04)): one from the vendor is `shareable`, one from the user has the `promptClass` that the user agreed to, and any other is `local_only`. No job in the shipped routing takes `local_only`, not even on the local tier. So a run with such a prompt cannot call a model, and a run that delegates to one cannot call one afterwards.
- A prompt hash (sha256 of normalized body, frontmatter and resolved tool descriptions) is computed at build time, never stored in the file, and recorded in every session trace and eval cassette ([14](14-testing-and-evals.md)).

Example:

```markdown
---
name: fitness
version: 1.0.0
description: Plans training around shifts and sleep; tracks sets and progression. Use for gym, workouts, recovery.
model: small
mode: proposer
tools: [query, propose, solve, mcp__strava__*, pack__fitness__weekly_volume]
skills: [progressive-overload]
engines: [schedule.cpsat]
promptClass: shareable
disallowedTools: []
dataClearance: pseudonymizable
riskCeiling: reversible
maxTurns: 12
maxBudget: 0.05
outputSchema: core.Proposal
---

You plan training for one person. Respect shift blocks and minimum sleep...
```

## Prompts

All model-facing text lives in `packs/core` and nowhere else ([C-27](../../CONSTRAINTS.md#c-27)):

| File                                   | Content                                                             |
| -------------------------------------- | ------------------------------------------------------------------- |
| `packs/core/system/harness.md`         | L0 harness prompt (how the harness works, tool rules, safety rules) |
| `packs/core/system/reader.md`          | Quarantined-reader prompt (local model, JSON grammar)               |
| `packs/core/system/compaction.md`      | L4 compaction summary prompt                                        |
| `packs/core/system/session-summary.md` | End-of-session summary (embedded for later `search`)                |
| `packs/core/agents/coordinator.md`     | Main agent                                                          |
| `packs/core/agents/pack-architect.md`  | pack-architect                                                      |
| `packs/core/HOME.md`                   | L1 template (placeholders only; the real `HOME.md` is a DB row)     |

The core pack is compiled to registry JSON at build time so the host loads trusted JSON and never links `pack-format` ([05](05-registry.md), [ADR-0016](../adr/README.md#adr-0016)). Versioning: semver in frontmatter, `packs/core/CHANGELOG.md`, re-recorded cassettes ([guides/change-a-prompt.md](../guides/change-a-prompt.md)).

## Model routing

Code refers to **tiers**, never model IDs ([C-27](../../CONSTRAINTS.md#c-27)). The tier table is host-owned config: schema `ModelRouting` in `packages/spec-schema`, shipped default `apps/host/config/model-routing.default.json` (job → tier, tier → provider/model, tier → max data class, price per Mtok for the budget meter, fallback order). agentd gets a read-only view over IPC; evals read the same file. Packs cannot change routing ([ADR-0025](../adr/README.md#adr-0025)).

| Job                                               | Tier                                                     | Tools                               | Data allowed                  |
| ------------------------------------------------- | -------------------------------------------------------- | ----------------------------------- | ----------------------------- |
| Quarantined reader (email, notifications, roster) | local, 4B class (9B for images), JSON grammar            | none                                | Raw untrusted text            |
| Compaction of a long run                          | the tier that the run itself uses                        | none                                | What the run has read         |
| Embeddings for `search`                           | local small embedding model                              | none                                | All                           |
| Main agent: routing, merge, re-plan               | small cloud (Haiku or mini class); local if offline-only | `run_subagent`, `solve`, read tools | IDs, enums, user-written text |
| Subagents (proposers)                             | small cloud by default, per-definition override          | per `AgentDefinition`               | Up to its data clearance      |
| pack-architect                                    | large cloud                                              | catalog read, validator             | Catalogs and intent only      |
| Scheduling, budgets, routing                      | deterministic engines via `solve`                        | —                                   | —                             |

The host counts each model request as a turn before it goes out and charges its cost from the provider's answer. A fallback is a request of its own, and starting a subagent uses a turn too ([ADR-0045](../adr/README.md#adr-0045)).

Fallback order: cloud strong → cloud fast → queue. `local_only` data never falls back to a cloud tier ([C-04](../../CONSTRAINTS.md#c-04)).

## SDK setup

- OpenAI Agents SDK behind `@hn/llm`; llama-server via the SDK's custom base URL; other providers via the AI SDK adapter (beta). Claude Agent SDK is not the core ([ADR-0005](../adr/README.md#adr-0005)).
- Model calls go to the host over the one local socket: agentd gives `@hn/llm` a `fetch` that sends `model.call`, and the answer comes back in `model.chunk` events ([ADR-0042](../adr/README.md#adr-0042)). MCP calls are tool calls: only the host talks to MCP servers ([C-02](../../CONSTRAINTS.md#c-02)).
- The SDK's trace export is disabled at construction; traces stay in the host store ([C-20](../../CONSTRAINTS.md#c-20)).
- Model output is validated by the generated validator, never `JSON.parse` plus cast.

## Lifecycle events

The runtime emits Claude Code's event names: `SessionStart`, `PreToolUse`, `PostToolUse`, `SubagentStart`, `SubagentStop`, `PreCompact`, `Stop`. Enforcement on these events happens only in the host ([04](04-tools-permissions-hooks.md), [C-12](../../CONSTRAINTS.md#c-12)).

Decisions: [ADR-0001](../adr/README.md#adr-0001), [ADR-0002](../adr/README.md#adr-0002), [ADR-0005](../adr/README.md#adr-0005), [ADR-0014](../adr/README.md#adr-0014), [ADR-0016](../adr/README.md#adr-0016), [ADR-0021](../adr/README.md#adr-0021), [ADR-0025](../adr/README.md#adr-0025) · Constraints: [C-01](../../CONSTRAINTS.md#c-01), [C-05](../../CONSTRAINTS.md#c-05), [C-10](../../CONSTRAINTS.md#c-10), [C-11](../../CONSTRAINTS.md#c-11), [C-12](../../CONSTRAINTS.md#c-12), [C-20](../../CONSTRAINTS.md#c-20), [C-27](../../CONSTRAINTS.md#c-27)
