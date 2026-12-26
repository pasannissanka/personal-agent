Status: target design (v1) · Implemented: event log, core entity projection, state hash (`apps/host/src/store`), schedules (`apps/host/src/scheduler`)

# 06 — Data model

Every pack reads and writes **one shared personal data model** on the node, so a trip, its booking email, the leave request and the spending link without per-pack glue. Packs extend these entities; they never create private stores. Canonical definitions: `packages/spec-schema` ([11](11-contracts.md)).

## Core entities

| Entity                  | Key fields                                                                               | Typical packs                |
| ----------------------- | ---------------------------------------------------------------------------------------- | ---------------------------- |
| Event (append-only log) | id (ULID), clock (HLC), source, kind, entity ref, payload, provenance, trust, data class | All: the source of truth     |
| Person / Organisation   | names, handles (email, Teams, social), role, importance                                  | Work, social, travel         |
| Place                   | label, coordinates, kind (home, work, gym, airport)                                      | Day planner, travel          |
| Calendar event / Shift  | start, end, fixed, source, roster version                                                | Day planner, work            |
| Task / Commitment       | title, due, effort, priority, status (monotonic), origin, pack                           | Work, all packs              |
| Goal                    | kind, target, cadence, horizon                                                           | Fitness, finance, social     |
| Document / Message      | source, sender, subject stub, body ref (local blob), trust                               | Work, travel                 |
| Transaction / Budget    | amount, currency, merchant, category, account alias                                      | Finance                      |
| Trip / Booking          | legs, times, booking reference (local only)                                              | Travel                       |
| Post / Campaign         | channel, draft, scheduled time, metrics                                                  | Social                       |
| Metric / Log            | value, unit, time (sets, sleep, weight, followers)                                       | Fitness, social, finance     |
| Plan block              | type, start, end, ref, locked, reason codes                                              | Main agent and engine output |

Every row carries **provenance** (which connector and item it came from), **trust** (user-written vs untrusted: email, DM, web) and a **data class** set at ingestion ([design/privacy.md](../design/privacy.md)). Every new spec field declares its data class; there is no default. A field's **effective class is the stricter** of the row's `data_class` and the field's own class (`x-hn-data-class` in `specs/dist`). Transaction and Document rows are always `local_only`; their schemas pin it.

## Traits

A new entity type must implement at least one trait, so the main agent, engines and generic UI can handle types agents invent ([ADR-0008](../adr/README.md#adr-0008)).

| Trait           | Fields                            |
| --------------- | --------------------------------- |
| `Timed`         | start, end, recurrence            |
| `Actionable`    | status, due, effort               |
| `Monetary`      | amount, currency, account         |
| `Located`       | place_ref, coordinates (lat, lon) |
| `Measurable`    | value, unit, measured_at          |
| `Authored`      | author_ref, authored_at           |
| `Participatory` | participants (person_ref, role)   |

The Zod definitions in `packages/spec-schema` are canonical: `TRAITS` (the shipped trait set), `CORE_ENTITIES` and `CORE_ENTITY_TRAITS` (the closed core types above and the traits each implements). Agent-invented types are registry `entity_type` objects, not entries there ([05](05-registry.md)). Each core entity spreads its traits' fields in, every field declares its data class as `x-hn-data-class`, and the specs are `trait-<name>`, `entity-<name>` and `log-event` in `specs/dist`.

**Extension rule:** an `entity_type` registry object either defines a new type or extends a core type with extra fields. It activates automatically only if purely additive; it must pass schema and trait conformance ([05](05-registry.md)).

## Event log and projections

- The event log is append-only: ULID IDs, hybrid logical clocks, provenance, trust and data class on every event.
- Entities are projections of the log. Core types change through `<type>.created`, `<type>.updated` and `<type>.deleted` events, applied in arrival order ([ADR-0036](../adr/README.md#adr-0036)). Rows live in one `entity` table, where a NULL body marks a deleted entity; trait columns and indexes are added to it when a query needs them.
- Appending and projecting are one transaction, so an event that does not fit the state never enters the log. Replaying the log yields the same state hash; this is a P1 exit gate ([14](14-testing-and-evals.md)).
- Schedules are a projection too. Slots missed while the machine slept give one firing, for the latest of them; each event stores the next slot, so replay reads no clock and no time zone data ([ADR-0040](../adr/README.md#adr-0040)).
- Phone-originated commands carry ULID + HLC, so replays are idempotent and ordered ([10](10-transport-and-sync.md)).
- Task status only moves forward; logs are append-only.

## Storage

| Store         | Technology                                                                                                                                                       | Holds                                                                                   |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Database      | SQLite (WAL) encrypted with SQLCipher; key derived from the node key in the OS keychain, or in a file on a headless node ([ADR-0037](../adr/README.md#adr-0037)) | Event log, entity tables, registry, sessions, memory rows, chunks, sealed vault secrets |
| Vectors       | sqlite-vec                                                                                                                                                       | Chunk and session-summary embeddings (model ID and dimensions per chunk)                |
| Keyword index | FTS5                                                                                                                                                             | Same chunks                                                                             |
| Blobs         | Encrypted blob folder with retention limit                                                                                                                       | Raw email bodies, documents, roster files                                               |

No process but hostd has a DB handle ([C-01](../../CONSTRAINTS.md#c-01)); inside hostd only `src/store/` opens it (module convention, [12](12-repo-and-boundaries.md#gaps)).

## Migrations

| Change                           | Mechanism                                                                                                                                          |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Schema of the node's own tables  | Expand-only migrations applied at boot after a DB snapshot ([13](13-deployment.md), [ADR-0048](../adr/README.md#adr-0048))                         |
| Spec version N → N+1 (contract)  | Upcasters in `specs/migrations/` ([11](11-contracts.md))                                                                                           |
| User data shape defined by packs | `lens` registry objects: declarative, type-checked against both schemas, shadow-run, diff shown, user-approved ([C-17](../../CONSTRAINTS.md#c-17)) |

Decisions: [ADR-0007](../adr/README.md#adr-0007), [ADR-0008](../adr/README.md#adr-0008), [ADR-0012](../adr/README.md#adr-0012), [ADR-0013](../adr/README.md#adr-0013) · Constraints: [C-01](../../CONSTRAINTS.md#c-01), [C-04](../../CONSTRAINTS.md#c-04), [C-17](../../CONSTRAINTS.md#c-17)
