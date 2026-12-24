---
id: WS06
title: "Integrations"
lead_lens: "Warden"
reviewers: [sandbox-reviewer, boundary-reviewer, prompt-reviewer]
owns:
  - "apps/host/src/mcp/**"
  - "evals/suites/reader/**"
depends_on: [WS02, WS03]
phases: [P1, P5, P7]
tasks:
  - id: WS06-P1-01
    title: "Node MCP server"
    phase: P1
    depends_on: [WS02-P1-09]
    paths: ["apps/host/src/mcp/server/**", "apps/host/src/harness/dispatch/**", "packages/spec-schema/**", "specs/**"]
    acceptance:
      - "hostd exposes kernel tools to agentd as an MCP server over the host socket; every tool name passes C-14"
      - "Every call goes through host dispatch (permissions, hooks, approvals, run-scope handle)"
      - "The M1 demo write lands in the event log"
      - "A subagent's summary goes back to its parent with the final data-class mark that Dispatch gives to onEnd (C-04, WS02-P1-09)"
      - "The memory tool calls Memory with the run of its ToolContext; a result is trusted only when the user or the host alone wrote all of it, and a subagent's summary never is (C-19, ADR-0043)"
    gate: P1-GATE-06
    size: M
    security: true
    labels: ["risk:security"]
  - id: WS06-P1-02
    title: "Host MCP client"
    phase: P1
    depends_on: [WS06-P1-01, WS03-P1-05, WS03-P1-09]
    paths: ["apps/host/src/mcp/client/**"]
    acceptance:
      - "MCP client transports are imported only in apps/host/src/mcp/client (C-02 rule green)"
      - "HTTP servers are reached only through the egress gateway /mcp route (C-03)"
      - "stdio servers start only through the launcher (C-06); P1 tests use a local fake server"
      - "A call is refused when the run's mark is more private than what the server may receive, also for a read tool: its arguments leave the node (C-04, WS02-P1-09)"
      - "A result that holds one of the server's secrets is withheld, also when the secret was handed out in an earlier call or comes back encoded (C-01, C-21, WS02-P1-09)"
    gate: P1-GATE-04
    size: M
    security: true
    labels: ["risk:security"]
---

# WS06 Integrations

**Mission:** the host is the only MCP client. Real data comes in without widening trust: connectors are host-only, pinned and audited, and untrusted text is read only by the quarantined reader.

## Owns

`apps/host/src/mcp/{server,client}`, Google adapters (under `apps/host/src/mcp/` when they arrive in P5), the quarantined reader and its eval suite.

## Depends on

WS02 (dispatch), WS03 (gateway, launcher). After P1 exits, connector PRs merge only with the WS03 `jail` job green (see [WS03](WS03-sandbox-egress.md#merge-gate-for-ws04-and-ws06)).

## Deliverables by phase

| Deliverable | Content                                                                                                                                                                                                                                     | Acceptance                                         |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| WS06-P1     | Node MCP server; host MCP client                                                                                                                                                                                                            | `P1-GATE-04`, `P1-GATE-06`; M1 demo                |
| WS06-P5     | Install cards (pinned hash, capability manifest, risk per tool) and drift suspension; Google Calendar and Drive on the vendor client; Gmail through the user's own Google project; quarantined reader (local model, JSON grammar, no tools) | `P5-GATE-01`…`P5-GATE-04`                          |
| WS06-P7     | Install-card reader summary and scan flags for skills                                                                                                                                                                                       | `P7-GATE-05` (SKILL.md text never alters the card) |

Long-lead: Google OAuth brand and sensitive-scope verification starts in P3 (WS10 files it), and is needed in P5.

## Constraints touched

C-02, C-03, C-06, C-16, C-21, C-29, C-30.

## ADRs

ADR-0006, ADR-0018, ADR-0022.

## Done when

Hostile MCP corpus and MCP conformance pass, and the egress audit finds no email text leaving the node.

## Risks

R6 (owner). Watch list: 4B-class model quality on 8 GB machines. Open questions: Gmail refresh-token lifetime, Google User Data Policy on LLM processing, reader output schema.
