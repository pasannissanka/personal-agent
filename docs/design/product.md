Status: target design (v1) · Implemented: — (stub)

# Product

Home Node is a personal operating layer. A self-hosted node on the user's own computer holds their tokens, data and agents; every life area (day planning, work, social media, travel, finance) plugs in as a **domain pack**. Phones and the web render plans the node has already computed. The vendor cloud is a blind relay ([ADR-0011](../adr/README.md#adr-0011)).

Scope, release cuts and timing are defined only in [plan/roadmap.md](../plan/roadmap.md). This file states intent and does not restate scope lists. How the system is built: [architecture](../architecture/README.md). What leaves the node: [privacy.md](privacy.md).

## Problem

A person's day is spread across a calendar, a roster file or photo, work chat, bank alerts, booking emails and several apps. Each tool plans alone, so a trip does not move the gym day, a night shift does not move sleep, and spending is not checked against the trip budget. Single-purpose apps cannot see each other's data; a cloud assistant that could would need to hold the user's raw mail, messages and bank data.

## Users

| User                                                                                       | Need                                                                     |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| Individual with irregular time (shift worker, commuter with long trips, solo professional) | One plan for time, money and attention that survives a sleeping computer |
| Person who will not hand raw mail, DMs or bank data to a vendor                            | Integrations and agents that run on their own machine                    |
| Power user or agency (later)                                                               | Add their own connectors, skills and packs                               |

The first user is the maintainer; the first shift pattern, roster and gym log are the reference scenario.

## Generalized personal agent

The product is one core that serves any life area through declarative packs, not a separate app per area ([ADR-0007](../adr/README.md#adr-0007)). "Build me a travel planner" means activating and customizing a pack, which keeps the product an assistant rather than an app builder. Agents never write executable code or UI code; they write typed, validated, signed data.

| Concern          | How the core handles it                                                                                                                                                    |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Who decides      | LLMs interpret and explain; deterministic engines place time, money and attention ([ADR-0021](../adr/README.md#adr-0021))                                                  |
| Who acts         | The main agent routes to subagents; subagents return typed Proposals; the host enforces permissions and approvals ([02](../architecture/02-harness.md))                    |
| Who can see data | The host filters context by data class; untrusted text is read only by a tool-less local reader ([03](../architecture/03-context-and-memory.md), [privacy.md](privacy.md)) |
| How it looks     | Agents write `surface/1` specs; one renderer draws them on every client ([09](../architecture/09-generated-ui.md))                                                         |

## Shared personal data model

Every pack reads and writes one shared model on the node, so the assistant can link a trip, its booking email, the leave request and the spending without per-pack glue. Packs extend core entities and never create private stores. Full tables and the event log: [06](../architecture/06-data-model.md).

| Core entity                              | Used by                      |
| ---------------------------------------- | ---------------------------- |
| Event (append-only log; source of truth) | All                          |
| Person / Organisation                    | Work, social, travel         |
| Place                                    | Day planner, travel          |
| Calendar event / Shift                   | Day planner, work            |
| Task / Commitment                        | Work, all packs              |
| Goal                                     | Fitness, finance, social     |
| Document / Message                       | Work, travel                 |
| Transaction / Budget                     | Finance                      |
| Trip / Booking                           | Travel                       |
| Post / Campaign                          | Social                       |
| Metric / Log                             | Fitness, social, finance     |
| Plan block                               | Main agent and engine output |

Every row carries provenance (which connector and item, trusted or untrusted) and a data class set at ingestion.

### Traits

A new `entity_type` must implement at least one **trait** (`Timed`, `Actionable`, `Monetary`, `Located`, `Measurable`, `Authored`, `Participatory`), so the main agent, engines and generic UI can handle types that an agent invents ([ADR-0008](../adr/README.md#adr-0008)). An extension that is purely additive activates automatically; changes to existing user data go only through declarative `lens` migrations that the user approves ([C-17](../../CONSTRAINTS.md#c-17)).

## Domain packs

A pack is a declarative bundle with the same on-disk layout as a Claude Code plugin ([ADR-0016](../adr/README.md#adr-0016)): agents, skills, hooks, entity types, queries, triggers, permissions and surfaces. It names the sources it reads, the entities it extends, the engine that decides, its agents, its screens and the risk class of every action. Registry kinds and validation: [05](../architecture/05-registry.md).

**Domain packs are built at runtime.** Only the built-in `core` pack ships with the app: the main agent and the **pack-architect**. When no existing subagent fits a goal, the main agent calls `propose_pack`; the pack-architect drafts a pack from catalog IDs only; the validator checks it; the user approves it on a card. Packs are never created in the middle of answering a request, and generated agents cannot spawn agents ([C-11](../../CONSTRAINTS.md#c-11), [ADR-0014](../adr/README.md#adr-0014)).

The source overview names five candidate first packs: day planner (shifts, sleep, gym), work to-dos, social media, travel and personal finance. They are examples of what the pack-architect builds, not packs that ship; which two are built as deep reference packs is a roadmap matter ([roadmap](../plan/roadmap.md)).

## Scenarios

### 06:00 morning brief

A user on a 06:00 shift wants one glanceable brief before leaving, built from what the node already knows:

| Input                   | Source                                            | Handling                                                                                                                                               |
| ----------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Roster (file or photo)  | Drive `drive.file` pick, or capture               | Parsed on the node into Shift entities                                                                                                                 |
| Calendar                | Google Calendar (sensitive scope)                 | Events synced into Calendar event entities                                                                                                             |
| Overnight notifications | Android notification listener, via the rules gate | Dropped, redacted or forwarded end-to-end encrypted; survivors become untrusted items read only by the quarantined reader, shown as unconfirmed to-dos |

Flow:

1. A `trigger` starts the day-planning subagent, or the evening build does it in advance. The subagent starts fresh with L0 + L1 + its own L2 + a brief ([03](../architecture/03-context-and-memory.md)).
2. It calls `query` for shifts, events and tasks and returns a typed Proposal; it never sees raw notification text.
3. The main agent merges proposals and calls the schedule engine through `solve`. Time is placed by the engine, not the model. If no plan satisfies every rule, the user is asked which rule to relax.
4. The node publishes a signed 48-hour bundle with a Today surface; each plan block stores its source and the solver's reason codes.
5. The phone renders the Today feed "as of" the bundle time, with no AI at render time, and answers "why is gym at 4pm?" from the reason codes with no model call ([10](../architecture/10-transport-and-sync.md)).

The brief must exist when the node is asleep: the phone holds the last signed bundle, shows its age, and re-syncs when the node wakes.

### Cross-pack re-plan

A booked trip adds travel blocks, moves gym days around the flights, pauses the posting schedule and checks spending against the trip budget in one re-plan, because every pack proposes into the same engines and the same data model.

### Approval of a risky action

A reply, a post or a write to an outside calendar stops at the Approvals inbox with its reason. A call above the run's risk ceiling is refused. The approval is bound to the exact tool and arguments. Money is never automated: the assistant prepares it and the user completes it in the provider's own app ([04](../architecture/04-tools-permissions-hooks.md)).

## What v1 proves

- The core serves more than one life area through packs that the pack-architect can build at runtime and a validator can check.
- Deterministic engines decide, so plans are repeatable and explained without an LLM call.
- The node is the only privileged process; the model runtime, local MCP servers and importers run jailed ([01](../architecture/01-trust-zones-and-processes.md), [07](../architecture/07-sandbox-and-egress.md)).
- Local-only data never reaches a cloud model, and the data-class promise holds under injection tests ([privacy.md](privacy.md), [14](../architecture/14-testing-and-evals.md)).
- Generated UI is signed data drawn by a fixed renderer, and the phone is useful with the node asleep.

The exact deliverables and gates for each of these are in [plan/roadmap.md](../plan/roadmap.md) and [plan/phases.yml](../plan/phases.yml).

## Non-goals

- Generating arbitrary apps or executable code from prompts.
- Autonomous money movement, bookings or publishing without approval.
- A vendor-hosted copy of the user's raw data.
