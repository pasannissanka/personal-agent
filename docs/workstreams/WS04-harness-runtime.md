---
id: WS04
title: "Harness runtime"
lead_lens: "Oracle"
reviewers: [boundary-reviewer, sandbox-reviewer, prompt-reviewer]
owns:
  - "apps/agentd/src/main.ts"
  - "apps/agentd/src/loop/**"
  - "apps/agentd/src/host-socket/**"
  - "apps/agentd/package.json"
  - "packages/harness-core/**"
  - "packages/llm/**"
  - "apps/host/config/model-routing.default.json"
depends_on: [WS01, WS02, WS03]
phases: [P0, P1, P4, P5, P6, P7]
tasks:
  - id: WS04-P0-01
    title: "P0-SPK-b Agents SDK on Bun and Node"
    phase: P0
    depends_on: [WS00-P0-01]
    paths: ["spike/**"]
    acceptance:
      - "On branch spike/w1-host-runtime (never merged): @openai/agents runs one turn with a tool call against llama-server over a Unix socket, on Bun and on Node"
      - "Tracing export is off and a network capture shows no trace request (C-20)"
      - "RunState is serialised at an approval interrupt and resumed in a new process"
      - "Recommended agentd runtime and evidence handed to WS00-P0-02 for ADR-0005"
    gate: P0-GATE-02
    size: M
    security: false
  - id: WS04-P1-01
    title: "@hn/llm and ReplayProvider"
    phase: P1
    depends_on: [WS00-P0-03, WS01-P1-04]
    paths: ["packages/llm/**"]
    acceptance:
      - "Provider interface over the Agents SDK whose base URL is the host /llm route, never a vendor URL (C-03)"
      - "ReplayProvider replays recorded responses keyed by request hash; a cassette miss fails the test"
      - "Code selects tiers, never model IDs (C-27)"
      - "A job uses its own fallback list, never the global fallbackOrder, and queue never becomes a cloud call; inherit without a parent is an error; a draft routing is refused outside replay tests (WS01-P1-04)"
    gate: P1-GATE-03
    size: M
    security: false
  - id: WS04-P1-02
    title: "agentd skeleton, jailed, tracing off"
    phase: P1
    depends_on: [WS04-P1-01, WS03-P1-04]
    paths: ["apps/agentd/src/main.ts", "apps/agentd/src/host-socket/**", "apps/agentd/package.json"]
    acceptance:
      - "agentd starts only through the launcher under hn-jail; started bare it exits unless HN_DEV_UNJAILED is set outside CI (C-07)"
      - "Its only I/O path is the host socket (C-03); a startup test proves trace export is off (C-20)"
      - "A startup check fails if any secret-shaped variable is in its environment (C-01)"
      - "Incoming frames are capped in bytes before parsing, and only host-direction methods are accepted (WS01-P1-01)"
    gate: P1-GATE-02
    size: M
    security: true
    labels: ["risk:security"]
  - id: WS04-P1-03
    title: "harness-core loop v0"
    phase: P1
    depends_on: [WS04-P1-02, WS02-P1-09, WS01-P1-05]
    paths: ["packages/harness-core/**", "apps/agentd/src/loop/**"]
    acceptance:
      - "One run: user message, model turn through /llm, tool call through host dispatch, tool result, final answer"
      - "An approval interrupt pauses the run and the host resumes it"
      - "Tool results enter context only through fenceUntrusted (C-29)"
      - "CI drives the loop with ReplayProvider and the testkit FakeHost"
      - "Restored state is parsed with a validator and a version check, and a mismatch fails the run; failed content is fenced like ok (C-29, ADR-0034)"
      - "Model calls go to the host as IPC messages on descriptor 4 (ADR-0042, WS01-P1-05)"
      - "A second run.start for a run that agentd already has is refused (C-10, WS04-P1-02 review)"
    gate: P1-GATE-03
    size: M
    security: true
    labels: ["risk:security"]
  - id: WS04-P4-01
    title: "Context layers L0 to L4 with a clearance filter"
    phase: P4
    depends_on: [WS01-P4-01]
    paths: ["packages/harness-core/**", "apps/agentd/src/loop/**", "apps/host/src/harness/**", "apps/host/src/registry/**", "packages/spec-schema/**", "specs/**", "crates/hn-specs/**", "docs/architecture/03-context-and-memory.md"]
    acceptance:
      - "A run gets L0 (how the harness works), L1 (HOME.md), L2 (its agent's prompt and notes), L3 (the brief and record ids) and L4 (the session), in this order"
      - "hostd leaves out every section above the run's clearance before anything goes to agentd (C-04). A property test plants canaries in each layer (P4-GATE-03)"
      - "Memory and the brief are rendered as data, and untrusted text only goes through fenceUntrusted (C-19, C-29)"
      - "Each layer has a size limit. hostd says what was cut and never cuts L0 or the agent's prompt"
      - "The added size is measured with a 3B and an 8B model, and the numbers are in the PR"
    gate: P4-GATE-03
    size: M
    security: true
    labels: ["risk:security"]
  - id: WS04-P4-02
    title: "Compaction of a long run"
    phase: P4
    depends_on: [WS04-P4-01]
    paths: ["packages/harness-core/**", "apps/agentd/src/loop/**", "apps/host/src/harness/**", "packs/core/system/**"]
    acceptance:
      - "At about 70% of the model's window the older part of a run is replaced by a summary; the brief, open approvals and record ids stay"
      - "The summary is data, and it keeps the class and the untrusted mark of what it replaces (C-04, C-29)"
      - "It uses the compaction job of the routing, and its cost counts for the run and the budget (ADR-0047)"
      - "A paused run that was compacted can be resumed"
      - "Only inside one run: keeping a conversation over several questions is not part of this card"
    gate: P4-GATE-03
    size: M
    security: false
  - id: WS04-P4-03
    title: "Subagents from the registry"
    phase: P4
    depends_on: [WS04-P4-01, WS01-P4-01]
    paths: ["packages/harness-core/**", "apps/agentd/src/loop/**", "apps/host/src/harness/**", "apps/host/src/mcp/server/**", "docs/architecture/02-harness.md"]
    acceptance:
      - "The main agent sees the active agents that it may start, each with its id and description, and no others. The list is made for each run, not written in the prompt"
      - "The text of a description from outside the vendor's pack is marked as data (C-29)"
      - "A subagent with an outputSchema gives a typed answer. hostd checks it; the subagent gets the errors once and may try again, and then the run fails"
      - "The Proposal of a subagent reaches the main agent as untrusted data. It changes nothing until it goes through propose"
      - "The child's tools, clearance, risk ceiling and limits are never above the parent's, and a child cannot start a child (C-11, property test)"
    gate: P4-GATE-04
    size: M
    security: true
    labels: ["risk:security"]
  - id: WS04-P4-04
    title: "Agents know today's date"
    phase: P4
    depends_on: [WS04-P4-01]
    paths: ["packages/spec-schema/**", "specs/**", "crates/hn-specs/**", "packages/harness-core/**", "packages/testkit/**", "apps/agentd/src/loop/**", "apps/host/src/harness/**"]
    acceptance:
      - "hostd gives each run its start time and the user's time zone, and the context has one line with the weekday, the date and the time"
      - "Tomorrow and next Monday become the right dates in a test with a scripted model, also in a subagent and at a change to summer time"
      - "The time is stored with the run: a resume and a replay use the stored one, never the clock"
      - "The line is hostd's own text and has no user data. A prompt-reviewer pass (C-27)"
    gate: P4-GATE-04
    size: S
    security: false
  - id: WS04-P4-05
    title: "Repair tool arguments that small models send as text"
    phase: P4
    depends_on: [WS04-P4-01]
    paths: ["packages/harness-core/**", "apps/agentd/src/loop/**"]
    acceptance:
      - "Where the tool's schema wants a list, an object, a number or a boolean and the model sent it as text, agentd turns the text into that value once. The generated validator then checks the whole call as before; nothing else is changed or guessed"
      - "A field that may hold text is never touched, and neither is a call that was already valid"
      - "hostd, the event log and the approval see the repaired call, so the user approves exactly what runs (C-13)"
      - "A call that is still wrong gets a reason that names the field and what it expects"
      - "Counts of valid first calls on an 8B model before and after, in the PR"
    gate: P4-GATE-04
    size: S
    security: false
  - id: WS04-P5-01
    title: "Agents find and use the tools of connectors"
    phase: P5
    depends_on: [WS02-P5-01]
    paths: ["packages/harness-core/**", "apps/agentd/**", "packs/core/**", "specs/fixtures/packs/day-planner/**", "specs/fixtures/packs/day-planner.agent.json", "apps/host/src/registry/core-pack.json", "apps/host/src/registry/core-pack.bun.test.ts", "apps/host/src/harness/**", "apps/host/src/mcp/server/**", "packages/spec-schema/**", "specs/**", "crates/hn-specs/**", "evals/suites/routing/**", "docs/architecture/02-harness.md"]
    acceptance:
      - "An agent sees which connectors there are, in the user's words. It gets the definitions of their tools when it looks for them, and not all of them in every prompt. The PR says how many tokens a prompt has with none and with 50 tools"
      - "An agent reaches only connectors that its definition allows. A subagent gets no more than its parent (C-11)"
      - "Descriptions, answers and errors of a server reach the model only fenced (C-29)"
      - "The main agent and the day planner read appointments from a connected calendar before they plan, and keep them free. Without a calendar they work as before"
      - "An appointment from a connector is not copied into the records without a Proposal that the user approves (C-13)"
      - "Prompt and pack version are raised, with a CHANGELOG entry and cases in the routing suite (C-27)"
    gate: P5-GATE-02
    size: M
    security: true
    labels: ["risk:security"]
---

# WS04 Harness runtime

**Mission:** the agent loop, context assembly, subagents and model access, running inside a jailed, tokenless `agentd` that sees the world only through its host socket.

## Owns

`apps/agentd` except `src/import/` (WS12), `@hn/harness-core`, `@hn/llm`, and the default model-routing config (ADR-0025). The prompts themselves live in `packs/core` (WS05, C-27).

## Depends on

WS01 (IPC, ModelRouting), WS02 (dispatch), WS03 (launcher, jail). After P1 exits, WS04 PRs merge only with the WS03 `jail` job green (see [WS03](WS03-sandbox-egress.md#merge-gate-for-ws04-and-ws06)).

## Deliverables by phase

| Deliverable | Content                                                                                                                                                      | Acceptance                                  |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------- |
| WS04-P0     | P0-SPK-b                                                                                                                                                     | Runtime recorded in ADR-0005 (`P0-GATE-02`) |
| WS04-P1     | `@hn/llm` with ReplayProvider, agentd skeleton under hn-jail, harness-core loop v0                                                                           | `P1-GATE-02`, `P1-GATE-03`; M1 demo         |
| WS04-P4     | Main agent with `run_subagent` and flat subagents (maxSpawnDepth=1); `AgentDefinition` compiler; context assembly L0–L4 with clearance filtering; compaction | `P4-GATE-03`, `P4-GATE-04`                  |
| WS04-P5     | MCP tool search for agents                                                                                                                                   | `P5-GATE-02`                                |
| WS04-P6     | Routing of private questions; default local models, from the [evals](../plan/local-model-evals.md)                                                           | `P6-GATE-08`                                |
| WS04-P7     | Progressive disclosure L0–L3 for skills; skill-selection evals                                                                                               | `P7-GATE-02`                                |

If spike b chose Node, only the `WS04-P1-*` acceptance commands change (R2).

## Constraints touched

C-01, C-03, C-07, C-11, C-15, C-20, C-27, C-29.

## ADRs

ADR-0001, ADR-0005, ADR-0014, ADR-0019, ADR-0025, ADR-0026.

## Done when

The main agent runs both reference packs under hn-jail on every shipped OS, the context-assembler canary test is green, and no model ID appears in code.

## Risks

R2 (owner). Open questions: AI SDK adapter leaving beta, `core.TurnResult` schema, `maxBudget`.
