/**
 * @hn/spec-schema: Zod 4 source of truth for all specs; emits committed JSON Schema; types are z.infer.
 * Zone: shared · Workstream: WS01 · Constraints: C-18, C-24
 * Architecture: docs/architecture/11-contracts.md
 */
import { z } from "zod";

export const PACKAGE_NAME = "@hn/spec-schema" as const;

// ==== Personal data model v0 (docs/architecture/06-data-model.md, ADR-0008) ====================
// Every object property declares a data class (C-04): there is no default.

/** Data class of a row or spec field (docs/glossary.md, docs/design/privacy.md, C-04). No default. */
export const DataClass = z.enum(["local_only", "pseudonymizable", "shareable"]);
export type DataClass = z.infer<typeof DataClass>;

/** JSON Schema keyword carrying a field's data class in specs/dist. */
export const DATA_CLASS_KEY = "x-hn-data-class" as const;

/** Tag a field with its data class (C-04). Every property of every data-model object goes through this. */
export function classed<T extends z.ZodType>(schema: T, dataClass: DataClass): T {
  return schema.meta({ [DATA_CLASS_KEY]: dataClass }) as T;
}

const L = "local_only";
const P = "pseudonymizable";
const S = "shareable";

// ---- Primitives -----------------------------------------------------------------------------

/** ULID: 26 Crockford base32 characters; the first is 0-7 so the value fits 128 bits. */
export const Ulid = z.string().regex(/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/);
export const Timestamp = z.iso.datetime({ offset: true });
export const Trust = z.enum(["user", "system", "untrusted"]);

export const EntityRef = z
  .object({
    type: classed(z.string().regex(/^[a-z][a-z0-9_]*$/), S),
    id: classed(Ulid, S),
  })
  .strict();

export const Hlc = z
  .object({
    physical: classed(z.int().min(0), P),
    logical: classed(z.int().min(0), P),
    node: classed(z.string().min(1).max(64), S),
  })
  .strict();

export const Provenance = z
  .object({
    source: classed(z.string().min(1).max(128), P),
    item_ref: classed(z.string().min(1), L).optional(),
  })
  .strict();

const ref = (dc: DataClass) => classed(EntityRef, dc);
const text = (dc: DataClass, max = 512) => classed(z.string().min(1).max(max), dc);
const level = () => classed(z.int().min(0).max(3), P);

/** First fields of every entity row. */
const envelope = {
  id: classed(Ulid, S),
  data_class: classed(DataClass, S),
  trust: classed(Trust, S),
  provenance: classed(Provenance, P),
  created_at: classed(Timestamp, P),
  updated_at: classed(Timestamp, P),
};

// ---- Traits (ADR-0008) ----------------------------------------------------------------------

const timed = {
  start: classed(Timestamp, P),
  end: classed(Timestamp, P).optional(),
  recurrence: text(P).optional(),
};
const actionable = {
  status: classed(z.enum(["todo", "in_progress", "done", "cancelled"]), P),
  due: classed(Timestamp, P).optional(),
  effort_minutes: classed(z.int().min(0), P).optional(),
};
const monetary = {
  amount: classed(z.string().regex(/^-?\d+(\.\d+)?$/), L),
  currency: classed(z.string().regex(/^[A-Z]{3}$/), P),
  account: text(L, 128).optional(),
};
const located = {
  place_ref: ref(P).optional(),
  coordinates: classed(
    z
      .object({
        lat: classed(z.number().min(-90).max(90), L),
        lon: classed(z.number().min(-180).max(180), L),
      })
      .strict(),
    L,
  ).optional(),
};
const measurable = {
  value: classed(z.number(), P),
  unit: text(S, 32),
  measured_at: classed(Timestamp, P),
};
const authored = {
  author_ref: ref(P).optional(),
  authored_at: classed(Timestamp, P),
};
const participatory = {
  participants: classed(
    z.array(z.object({ person_ref: ref(P), role: text(P, 64).optional() }).strict()),
    P,
  ),
};

export const TraitName = z.enum([
  "timed",
  "actionable",
  "monetary",
  "located",
  "measurable",
  "authored",
  "participatory",
]);
export type TraitName = z.infer<typeof TraitName>;

const traitShapes = { timed, actionable, monetary, located, measurable, authored, participatory };

export const TRAITS = {
  timed: z.object(timed).strict(),
  actionable: z.object(actionable).strict(),
  monetary: z.object(monetary).strict(),
  located: z.object(located).strict(),
  measurable: z.object(measurable).strict(),
  authored: z.object(authored).strict(),
  participatory: z.object(participatory).strict(),
} as const satisfies Record<TraitName, z.ZodObject>;

// ---- Entities -------------------------------------------------------------------------------

const kind = <const T extends readonly [string, ...string[]]>(values: T) =>
  classed(z.enum(values), S);

/**
 * The shipped core entity types (closed, ADR-0008) and the traits each implements; their fields are spread
 * into the entity. Agent-invented types are registry `entity_type` objects (docs/architecture/05-registry.md),
 * not entries here.
 */
export const CORE_ENTITY_TRAITS = {
  person: [],
  place: ["located"],
  calendar_event: ["timed", "located", "participatory"],
  task: ["actionable"],
  goal: ["measurable"],
  document: ["authored", "participatory"],
  transaction: ["monetary", "timed"],
  trip: ["timed"],
  post: ["authored"],
  metric: ["measurable"],
  plan_block: ["timed"],
} as const satisfies Record<string, readonly TraitName[]>;

const own = {
  person: {
    kind: kind(["person", "organisation"]),
    names: classed(z.array(z.string().min(1).max(256)).min(1), P),
    handles: classed(
      z.array(
        z
          .object({
            kind: kind(["email", "phone", "teams", "social"]),
            value: text(L, 256),
          })
          .strict(),
      ),
      L,
    ).optional(),
    role: text(P, 128).optional(),
    importance: level().optional(),
  },
  place: {
    label: text(P, 256),
    kind: classed(z.enum(["home", "work", "gym", "airport", "other"]), P),
  },
  calendar_event: {
    kind: kind(["event", "shift"]),
    title: text(P),
    fixed: classed(z.boolean(), P),
    roster_version: text(P, 64).optional(),
  },
  task: {
    kind: kind(["task", "commitment"]),
    title: text(P),
    priority: level().optional(),
    origin: text(P, 128).optional(),
    pack: text(S, 64).optional(),
  },
  goal: {
    kind: text(P, 64),
    target: text(P),
    cadence: text(P, 64).optional(),
    horizon: classed(Timestamp, P).optional(),
  },
  document: {
    kind: kind(["document", "message"]),
    subject_stub: text(L).optional(),
    body_ref: text(L, 256),
  },
  transaction: {
    kind: kind(["transaction", "budget"]),
    merchant: text(L, 256).optional(),
    category: text(P, 64).optional(),
    period: text(P, 64).optional(),
  },
  trip: {
    kind: kind(["trip", "booking"]),
    legs: classed(
      z.array(
        z
          .object({
            from_ref: ref(P),
            to_ref: ref(P),
            depart: classed(Timestamp, P),
            arrive: classed(Timestamp, P),
          })
          .strict(),
      ),
      P,
    ),
    booking_reference: text(L, 128).optional(),
  },
  post: {
    kind: kind(["post", "campaign"]),
    channel: text(S, 64),
    draft: classed(z.string().max(65536), S),
    scheduled_at: classed(Timestamp, S).optional(),
    metrics: classed(z.record(z.string(), z.number()), S).optional(),
  },
  metric: { kind: text(P, 64) },
  plan_block: {
    block_type: text(P, 64),
    ref: ref(P).optional(),
    locked: classed(z.boolean(), P),
    reason_codes: classed(z.array(z.string().min(1).max(64)), P),
  },
} satisfies Record<keyof typeof CORE_ENTITY_TRAITS, z.ZodRawShape>;

/**
 * Entities whose rows are always local_only (docs/design/privacy.md: bank transactions, Gmail and Drive
 * content, DMs). The schema pins their row class; a field's effective class is the stricter of the row's
 * data_class and its own x-hn-data-class (docs/architecture/06-data-model.md).
 */
const LOCAL_ONLY_ROWS = { transaction: true, document: true } as const;

function entity<N extends keyof typeof CORE_ENTITY_TRAITS>(name: N) {
  const parts: z.ZodRawShape[] = [
    envelope,
    own[name],
    ...CORE_ENTITY_TRAITS[name].map((t: TraitName) => traitShapes[t]),
  ];
  const seen = new Set<string>();
  for (const key of parts.flatMap(Object.keys)) {
    if (seen.has(key)) throw new Error(`spec-schema: entity ${name} defines field ${key} twice`);
    seen.add(key);
  }
  const rowClass =
    name in LOCAL_ONLY_ROWS ? { data_class: classed(z.literal("local_only"), S) } : {};
  return z.object({ ...Object.assign({}, ...parts), ...rowClass }).strict();
}

export const Person = entity("person");
export const Place = entity("place");
export const CalendarEvent = entity("calendar_event");
export const Task = entity("task");
export const Goal = entity("goal");
export const Document = entity("document");
export const Transaction = entity("transaction");
export const Trip = entity("trip");
export const Post = entity("post");
export const Metric = entity("metric");
export const PlanBlock = entity("plan_block");

export const CORE_ENTITIES = {
  person: Person,
  place: Place,
  calendar_event: CalendarEvent,
  task: Task,
  goal: Goal,
  document: Document,
  transaction: Transaction,
  trip: Trip,
  post: Post,
  metric: Metric,
  plan_block: PlanBlock,
} as const satisfies Record<keyof typeof CORE_ENTITY_TRAITS, z.ZodObject>;

export type Person = z.infer<typeof Person>;
export type Place = z.infer<typeof Place>;
export type CalendarEvent = z.infer<typeof CalendarEvent>;
export type Task = z.infer<typeof Task>;
export type Goal = z.infer<typeof Goal>;
export type Document = z.infer<typeof Document>;
export type Transaction = z.infer<typeof Transaction>;
export type Trip = z.infer<typeof Trip>;
export type Post = z.infer<typeof Post>;
export type Metric = z.infer<typeof Metric>;
export type PlanBlock = z.infer<typeof PlanBlock>;

// ---- Log event ------------------------------------------------------------------------------

/** One append-only event: the source of truth; entity rows are projections of the log. */
export const LogEvent = z
  .object({
    id: classed(Ulid, S),
    clock: classed(Hlc, P),
    source: text(P, 128),
    kind: classed(z.string().regex(/^[a-z][a-z0-9_.]*$/), S),
    entity_ref: ref(P),
    payload: classed(z.record(z.string(), z.unknown()), L),
    provenance: classed(Provenance, P),
    trust: classed(Trust, S),
    data_class: classed(DataClass, S),
  })
  .strict();
export type LogEvent = z.infer<typeof LogEvent>;

const kebab = (s: string) => s.replace(/_/g, "-");

/** The data-model entries of the spec registry. */
export const dataModelSpecs: Readonly<Record<string, z.ZodType>> = Object.freeze({
  ...Object.fromEntries(Object.entries(TRAITS).map(([n, s]) => [`trait-${kebab(n)}`, s])),
  ...Object.fromEntries(Object.entries(CORE_ENTITIES).map(([n, s]) => [`entity-${kebab(n)}`, s])),
  "log-event": LogEvent,
});

// ==== Tool names (C-14) =========================================================================

/** C-14: every tool name fits provider function-name limits. Re-exported by @hn/validate. */
export const TOOL_NAME_CHARSET = /^[a-zA-Z0-9_-]{1,64}$/;

// An ID (MCP server, pack, tool): no `__`, no leading or trailing `_`, so `__` always separates tiers.
const ID = "[A-Za-z0-9-]+(?:_[A-Za-z0-9-]+)*";
const CORE = "[a-z][a-z0-9]*(?:_[a-z0-9]+)*";

/**
 * C-14 tool-name grammar: core `snake_case`, `mcp__<server>__<tool>`, `pack__<pack>__<name>`
 * (docs/architecture/04-tools-permissions-hooks.md). Stateless: no g or y flag.
 */
export const TOOL_NAME_GRAMMAR = new RegExp(`^(?:${CORE}|mcp__${ID}__${ID}|pack__${ID}__${ID})$`);

/** A tool name of any tier (C-14). Length 1..64 as well as the grammar. */
export const ToolName = z.string().min(1).max(64).regex(TOOL_NAME_GRAMMAR);
export type ToolName = z.infer<typeof ToolName>;

/**
 * The core tools shipped with the app: exactly the table in docs/architecture/04 (a test keeps them in
 * step). catalog_search, catalog_get and validate_pack are pack-architect tools (OQ-10).
 */
export const CoreToolName = z.enum([
  "query",
  "get_entity",
  "search",
  "propose",
  "solve",
  "memory",
  "skill",
  "run_skill_script",
  "ask_user",
  "run_subagent",
  "propose_pack",
  "catalog_search",
  "catalog_get",
  "validate_pack",
]);
export type CoreToolName = z.infer<typeof CoreToolName>;

/**
 * Every spec `pnpm specs:gen` emits, by spec id (kebab-case). Each becomes specs/dist/<id>.schema.json,
 * the validator of record (ADR-0009). Add a spec here to publish it.
 */
export const specs: Readonly<Record<string, z.ZodType>> = Object.freeze({
  "core-tool-name": CoreToolName,
  "data-class": DataClass,
  "tool-name": ToolName,
  ...dataModelSpecs,
});
