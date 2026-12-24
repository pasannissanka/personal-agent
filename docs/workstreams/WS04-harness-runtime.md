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
phases: [P0, P1, P4, P5, P7]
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
    depends_on: [WS04-P1-02, WS02-P1-09]
    paths: ["packages/harness-core/**", "apps/agentd/src/loop/**"]
    acceptance:
      - "One run: user message, model turn through /llm, tool call through host dispatch, tool result, final answer"
      - "An approval interrupt pauses the run and the host resumes it"
      - "Tool results enter context only through fenceUntrusted (C-29)"
      - "CI drives the loop with ReplayProvider and the testkit FakeHost"
      - "Restored state is parsed with a validator and a version check, and a mismatch fails the run; failed content is fenced like ok (C-29, ADR-0034)"
      - "Model calls reach the host over what the launcher gives agentd: one unnamed socket on descriptor 4 that already carries IPC, while @hn/llm asks for a socket path; settle the framing with WS03-P1-05 (C-03, C-09, WS04-P1-02)"
      - "A second run.start for a run that agentd already has is refused (C-10, WS04-P1-02 review)"
    gate: P1-GATE-03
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
