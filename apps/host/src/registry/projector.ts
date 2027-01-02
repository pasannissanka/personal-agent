/** Projects registry events into the `registry_object` table and refuses the ones that break a rule (ADR-0038). */
import { createHash } from "node:crypto";
import { DataClass, type LogEvent, type RegistryObject, RegistryState } from "@hn/spec-schema";
import { parseToolName, validate } from "@hn/validate";
import { canonicalJson, type Projector, type Store } from "../store/index";
import { RegistryError } from "./errors";

export const TYPE = "registry_object";
export const SUBMITTED = `${TYPE}.submitted`;
export const STATE_CHANGED = `${TYPE}.state_changed`;
/** What a suspended server has in place of the approved tools. Follows the change of its state at once (C-16). */
export const DRIFTED = `${TYPE}.drifted`;

const NEXT: Record<RegistryState, readonly RegistryState[]> = {
  draft: ["validated", "retired"],
  validated: ["shadow", "retired"],
  shadow: ["active", "retired"],
  active: ["deprecated"],
  // Back to active is the rollback.
  deprecated: ["active", "retired"],
  retired: [],
};

/** The pack that ships with the app. */
export const VENDOR_PACK = "core";

/**
 * The class of an agent's prompt and description, which counts for the mark of a run that reads them (C-04). The user
 * agreed to the one that their own agent states, with both in view (ADR-0049). What came with the product holds nothing
 * private. For any other author nobody knows what the run that wrote the text had seen.
 */
export function promptClassOf({
  author,
  body,
}: Pick<RegistryObject, "author" | "body">): DataClass {
  if (author === "vendor") return "shareable";
  const stated = author === "user" ? DataClass.safeParse(body.promptClass) : undefined;
  return stated?.data ?? "local_only";
}
/** The pack-architect is a model, so what it writes is untrusted. */
export const TRUST = { vendor: "system", user: "user", "pack-architect": "untrusted" } as const;

const invalidEvent = (reason: string) => new RegistryError("registry.invalid_event", reason);

/** Covers every field except `state` and `content_hash`, so also the author. */
export function contentHash(object: object): string {
  const { state: _, content_hash: __, ...content } = object as Partial<RegistryObject>;
  return `sha256:${createHash("sha256").update(canonicalJson(content)).digest("hex")}`;
}

/** The pack that an object belongs to; a pack belongs to itself. Empty when there is none. */
export const packOf = (o: RegistryObject): string => (o.kind === "pack" ? o.id : (o.pack ?? ""));

export function parseObject(value: unknown): RegistryObject {
  const result = validate("registry-object", value);
  if (!result.ok) {
    throw new RegistryError(
      "registry.invalid_object",
      "it does not match the registry-object spec",
    );
  }
  const object = result.value as RegistryObject;
  if (object.kind === "pack" && object.pack !== undefined) {
    throw new RegistryError("registry.invalid_object", "a pack cannot belong to a pack");
  }
  // Never shortened: two names for one tool could slip past a rule that matches on names (C-14).
  if (object.kind === "tool" && !parseToolName(`pack__${object.pack ?? ""}__${object.id}`)) {
    const detail = "a tool needs a pack, and pack__<pack>__<id> must be a tool name";
    throw new RegistryError("registry.invalid_object", detail);
  }
  return object;
}

/**
 * Refuses a name that someone else's object has. Only objects that are or were in force count: a draft that nobody
 * approved must not block a name for good. So this runs again when an object becomes active.
 */
function requireName(store: Store, ref: string): void {
  const others = "SELECT 1 FROM registry_object me JOIN registry_object other";
  const inForce = "other.state IN ('active', 'deprecated')";
  const taken =
    store.get(
      `SELECT 1 FROM registry_object WHERE ref = ? AND pack = '${VENDOR_PACK}' AND author <> 'vendor'`,
      ref,
    ) ??
    store.get(
      `${others} USING (pack) WHERE me.ref = ? AND ${inForce} AND (pack <> '' OR (other.kind = me.kind AND other.id = me.id)) AND (other.author = 'vendor') <> (me.author = 'vendor')`,
      ref,
    ) ??
    // The pack is not part of mcp__<server>__<tool>, so two servers would share their tool names (C-14).
    store.get(
      `${others} USING (kind, id) WHERE me.ref = ? AND ${inForce} AND kind = 'mcp_server' AND other.pack <> me.pack`,
      ref,
    );
  if (taken) throw new RegistryError("registry.pack_owned", "the name belongs to another object");
}

function submit(store: Store, event: LogEvent): void {
  const object = parseObject(event.payload);
  if (object.state !== "draft") throw invalidEvent("a submitted object is a draft");
  if (event.entity_ref.id !== event.id) throw invalidEvent("the reference is not the event's id");
  if (contentHash(object) !== object.content_hash) {
    throw new RegistryError("registry.hash_mismatch", "content_hash does not match the content");
  }
  // Else an object written by an agent could pass as the vendor's.
  if (event.trust !== TRUST[object.author]) throw invalidEvent("the trust does not fit the author");
  const { kind, id, version, author } = object;
  const pack = packOf(object);
  const sameVersion = "kind = ? AND pack = ? AND id = ? AND author = ? AND version = ?";
  const sql = `SELECT 1 FROM registry_object WHERE ${sameVersion}`;
  if (store.get(sql, kind, pack, id, author, version)) {
    throw new RegistryError("registry.version_exists", "this version was submitted before");
  }
  store.run(
    "INSERT INTO registry_object (ref, kind, pack, id, version, author, state, object) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    event.id,
    kind,
    pack,
    id,
    version,
    author,
    object.state,
    canonicalJson(object),
  );
  requireName(store, event.id);
}

function changeState(store: Store, event: LogEvent): void {
  const { state, ...rest } = event.payload;
  const to = RegistryState.safeParse(state);
  if (!to.success || Object.keys(rest).length > 0) throw invalidEvent("the payload is one state");
  // An agent can propose an object, never put it in force (C-15).
  if (event.trust === "untrusted") throw invalidEvent("an untrusted source cannot change a state");
  const ref = event.entity_ref.id;
  const row = store.get("SELECT kind, state FROM registry_object WHERE ref = ?", ref);
  if (!row) throw new RegistryError("registry.not_found", "there is no such object");
  const from = row.state as RegistryState;
  if (!NEXT[from].includes(to.data)) {
    throw new RegistryError("registry.illegal_transition", `${from} to ${to.data}`);
  }
  if (to.data === "active") {
    // Also one that is suspended: only the user can approve what it has now (C-16).
    if (row.kind === "mcp_server" && event.trust !== "user")
      throw invalidEvent("only the user puts a server in force");
    if (activeVersion(store, ref)) {
      throw new RegistryError("registry.already_active", "another version is active");
    }
    requireName(store, ref);
  }
  store.run("UPDATE registry_object SET state = ? WHERE ref = ?", to.data, ref);
}

/** Changes no state: the log alone keeps it. Its text is the server's, so nobody may trust it. */
function drifted(store: Store, event: LogEvent): void {
  const { tools, ...rest } = event.payload;
  const row = store.get(
    "SELECT kind, state FROM registry_object WHERE ref = ?",
    event.entity_ref.id,
  );
  const isSuspended = row?.kind === "mcp_server" && row.state === "deprecated";
  if (!isSuspended || event.trust !== "untrusted")
    throw invalidEvent("only a server that is not in force has drifted");
  if ((tools !== undefined && !Array.isArray(tools)) || Object.keys(rest).length > 0)
    throw invalidEvent("the payload is a list of tools");
}

/** The reference of the active version of the same object as `ref`. */
export function activeVersion(store: Store, ref: string): string | undefined {
  const sql =
    "SELECT b.ref FROM registry_object a JOIN registry_object b USING (kind, pack, id) WHERE a.ref = ? AND b.state = 'active'";
  return store.get(sql, ref)?.ref as string | undefined;
}

export const registryProjector: Projector = {
  tables: [
    {
      name: "registry_object",
      columns: ["ref", "kind", "pack", "id", "version", "author", "state", "object"],
      key: ["ref"],
    },
  ],
  handles: (kind) => [SUBMITTED, STATE_CHANGED, DRIFTED].includes(kind),
  apply(store, event) {
    if (event.entity_ref.type !== TYPE) throw invalidEvent("the reference has another type");
    if (event.kind === SUBMITTED) submit(store, event);
    else if (event.kind === DRIFTED) drifted(store, event);
    else changeState(store, event);
  },
};
