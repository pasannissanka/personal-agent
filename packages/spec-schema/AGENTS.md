# @hn/spec-schema — Zod 4 source of truth for all specs; emits committed JSON Schema; types are z

Zone: shared · Workstream: WS01 · Active from: P0 · Status: v0 (`DataClass`, data model, `ToolName`, `CoreToolName`, kernel IPC, local clients, solver, UI catalog, surface, query, capability manifest, registry envelope, agent definition, Proposal, turn result, model routing, core tool arguments)

## Purpose

Zod 4 source of truth for all specs; emits committed JSON Schema; types are z.infer.

## Owns / does not own

Owns: schemas, catalog metadata. Does not own: runtime logic or generated outputs (specs/dist).

## May import / must not import

May import: npm zod only. Must not import: any @hn package, node:/bun:, react (C-18, C-24). .dependency-cruiser.cjs is authoritative.

## Invariants

- MUST import only zod (C-18).
- Banned constructs per docs/architecture/11-contracts.md.
- Every object property is wrapped in `classed(schema, dataClass)` (C-04); a test fails on a property without one.
- `CORE_ENTITIES` / `CORE_ENTITY_TRAITS` are the closed, shipped entity types (ADR-0008); agent-invented types live in the registry, never here.
- Kernel IPC has one schema per direction; hostd validates agentd's requests and events only against `IpcAgentRequest` / `IpcAgentEvent`; agentd replies with `ack` or an error only. Every message carries `handle: RunHandle` (C-10); no field names the caller, which is the socket (C-09).
- Local clients (`local-request`, `local-response`, `local-event`, ADR-0046) share no request or event with kernel IPC and carry no handle. The shapes of `hello` and `unsupported_version` never change; any other change raises `LOCAL_VERSION`, and `LOCAL_SINCE` names what is new. Only the kinds `permission` and `agent` can be added there (ADR-0050). A provider's key is a field of `setup.apply` only, marked `writeOnly`, so that the generated Rust type prints `[redacted]` (C-21, ADR-0055).
- The solver contract (`solve-request`, `solve-result`) carries whole minutes and ids only: no title, note, date or time zone (ADR-0021).
- UI catalog and surfaces (`surface-component`, `ui-catalog-entry`, `UI_CATALOG`, `surface`): intents, pointers and command ids only; no colour, pixel, code or risk class, and no raw value where a pointer is needed (C-13, C-15, ADR-0010). A registered `query` holds names, literals and `{today: n}` only: no SQL, no expression.
- A Zod rule JSON Schema cannot express goes in `REFINEMENTS` and is named in the spec's `x-hn-refine`; fixtures only it rejects carry `"refine"` in their `.expect.json`.
- A spec is published by adding it to the `specs` registry (kebab-case id); `pnpm specs:gen` emits specs/dist/<id>.schema.json.

## Commands

- `pnpm --filter @hn/spec-schema typecheck|test|lint`

## Tests

Vitest, colocated `src/**/*.test.ts`.

## Read first

docs/architecture/11-contracts.md; ADR-0009
