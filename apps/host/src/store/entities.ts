/** Projects `<type>.created`, `.updated` and `.deleted` events into the `entity` table (ADR-0036). */
import { CORE_ENTITIES, type LogEvent } from "@hn/spec-schema";
import { validate } from "@hn/validate";
import { StoreError } from "./errors";
import { canonicalJson, issueCodes, MAX_BYTES, type Projector } from "./projector";
import type { Store } from "./sqlite";

type Entity = Record<string, unknown>;

/** The host sets these from the event, never from its payload. */
const ENVELOPE = ["id", "data_class", "trust", "provenance", "created_at", "updated_at"];
/** Strictest first (C-04). */
const DATA_CLASSES = ["local_only", "pseudonymizable", "shareable"];
/** Least trusted first. */
const TRUST = ["untrusted", "system", "user"];
const TASK_STEP: Record<string, number> = { todo: 0, in_progress: 1, done: 2, cancelled: 2 };

const refuse = (reason: string) => new StoreError("store.event_refused", reason);

/** Whichever of the two comes first in `order`. */
const lower = (order: readonly string[], a: unknown, b: unknown) =>
  order[Math.min(order.indexOf(String(a)), order.indexOf(String(b)))];

function parseKind(kind: string): { type: string; verb: string } | undefined {
  const [, type, verb] = /^([a-z_]+)\.(created|updated|deleted)$/.exec(kind) ?? [];
  return type && verb && Object.hasOwn(CORE_ENTITIES, type) ? { type, verb } : undefined;
}

function timestamp(event: LogEvent): string {
  const time = new Date(event.clock.physical);
  if (Number.isNaN(time.getTime())) throw refuse("the clock is out of range");
  return time.toISOString();
}

function create(event: LogEvent): Entity {
  const at = timestamp(event);
  return {
    ...event.payload,
    id: event.entity_ref.id,
    data_class: event.data_class,
    trust: event.trust,
    provenance: event.provenance,
    created_at: at,
    updated_at: at,
  };
}

function merge(before: Entity, event: LogEvent): Entity {
  const row: Entity = {
    ...before,
    ...event.payload,
    data_class: lower(DATA_CLASSES, before.data_class, event.data_class),
    trust: lower(TRUST, before.trust, event.trust),
    updated_at: timestamp(event),
  };
  for (const [key, value] of Object.entries(event.payload)) if (value === null) delete row[key];
  return row;
}

function apply(store: Store, event: LogEvent): void {
  const kind = parseKind(event.kind);
  const { type, id } = event.entity_ref;
  if (kind?.type !== type) throw refuse("the kind and entity_ref name different types");
  if (ENVELOPE.some((key) => Object.hasOwn(event.payload, key))) {
    throw refuse("the payload sets a field that the host sets");
  }
  const stored = store.get("SELECT body FROM entity WHERE type = ? AND id = ?", type, id);
  // A new row under a deleted id could be less private than the old one (C-04).
  if (stored?.body === null) throw refuse("the entity was deleted");
  if (kind.verb === "created" ? stored : !stored) {
    throw refuse(stored ? "the entity already exists" : "the entity does not exist");
  }
  if (kind.verb === "deleted") {
    if (Object.keys(event.payload).length > 0) throw refuse("a deletion has no payload");
    store.run("UPDATE entity SET body = NULL WHERE type = ? AND id = ?", type, id);
    return;
  }

  const before = stored ? (JSON.parse(String(stored.body)) as Entity) : undefined;
  const result = validate(
    `entity-${type.replaceAll("_", "-")}`,
    before ? merge(before, event) : create(event),
  );
  if (!result.ok) throw refuse(`the entity would be invalid (${issueCodes(result.issues)})`);
  const after = result.value as Entity;
  if (before && type === "task" && before.status !== after.status) {
    const step = (row: Entity) => TASK_STEP[String(row.status)] ?? 0;
    if (step(after) <= step(before)) throw refuse("a task status only moves forward");
  }
  const body = canonicalJson(after);
  if (Buffer.byteLength(body) > MAX_BYTES) throw refuse(`the entity exceeds ${MAX_BYTES} bytes`);
  store.run("INSERT OR REPLACE INTO entity VALUES (?, ?, ?)", type, id, body);
}

export const entityProjector: Projector = {
  tables: [{ name: "entity", columns: ["type", "id", "body"], key: ["type", "id"] }],
  handles: (kind) => parseKind(kind) !== undefined,
  apply,
};
