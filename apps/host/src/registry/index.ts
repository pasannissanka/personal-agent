/**
 * hostd module `registry`: the runtime objects and their lifecycle. Owning workstream: WS02. Constraints: C-14, C-15,
 * C-16, C-17, C-30. Architecture: docs/architecture/05-registry.md, ADR-0038 (see CONSTRAINTS.md for rules).
 */
import type {
  LogEvent,
  McpServer,
  RegistryAuthor,
  RegistryKind,
  RegistryObject,
  RegistryState,
} from "@hn/spec-schema";
import type { EventLog, Row, Store } from "../store/index";
import { RegistryError } from "./errors";
import {
  activeVersion,
  DRIFTED,
  packOf,
  parseObject,
  STATE_CHANGED,
  SUBMITTED,
  TRUST,
  TYPE,
} from "./projector";

export { RegistryError, type RegistryErrorCode } from "./errors";
export { contentHash, registryProjector } from "./projector";
export { readSurface } from "./surfaces";
export { applyChange, type ObjectChange, previewChange } from "./user-objects";

/**
 * What is wrong with an object of one kind, most of all with its body. Empty when it may be used. The codes are fixed
 * words of the host, never content (C-26).
 */
export type BodyCheck = (
  body: RegistryObject["body"],
  object: RegistryObject,
  registry: Pick<Registry, "active">,
) => readonly { code: string }[];

export interface RegistryOptions {
  store: Store;
  /** The log of `store`, with `registryProjector` among its projectors. */
  log: EventLog;
  /** A new id and time for each event. */
  stamp: () => Pick<LogEvent, "id" | "clock">;
  /** A kind without a check cannot leave `draft`: the object spec does not look into the body. */
  checks?: Partial<Record<RegistryKind, BodyCheck>>;
}

type ServerTool = McpServer["tools"][number];

/** States that say the host has checked the object. */
const CHECKED: readonly RegistryState[] = ["validated", "shadow", "active"];

const toObject = (row: Row): RegistryObject => ({
  ...(JSON.parse(String(row.object)) as RegistryObject),
  state: row.state as RegistryState,
});

export class Registry {
  readonly #options: RegistryOptions;

  constructor(options: RegistryOptions) {
    this.#options = options;
  }

  /**
   * Adds a draft and returns its reference. `author` is who the host authenticated. The claim's own state and author
   * do not count, and its content_hash must match the content with the real author.
   */
  submit(claim: unknown, author: RegistryAuthor): string {
    const object: RegistryObject = { ...parseObject(claim), state: "draft", author };
    const event = this.#event(SUBMITTED, object, TRUST[author]);
    this.#options.log.append([event]);
    return event.id;
  }

  /**
   * Moves an object to another state. Activating a version deprecates the active one. This does not ask for approval:
   * the caller must have it before it activates an object.
   */
  changeState(ref: string, to: RegistryState, by: "user" | "system"): void {
    const { store, log } = this.#options;
    const object = this.get(ref);
    if (!object) throw new RegistryError("registry.not_found", "there is no such object");
    if (CHECKED.includes(to)) this.check(object);
    const before = to === "active" ? activeVersion(store, ref) : undefined;
    const events: LogEvent[] = [];
    if (before && before !== ref) {
      events.push(this.#event(STATE_CHANGED, { state: "deprecated" }, by, before));
    }
    events.push(this.#event(STATE_CHANGED, { state: to }, by, ref));
    log.append(events);
  }

  /**
   * Takes a server out of force because its tools are not the approved ones. `tools` is what it has now, in the form of
   * the spec `mcp-server`, or undefined when nobody may see it. The object keeps the old ones. Only the user brings it
   * back (C-16).
   */
  suspend(ref: string, tools: readonly ServerTool[] | undefined): void {
    const object = this.get(ref);
    if (object?.kind !== "mcp_server" || object.state !== "active")
      throw new RegistryError("registry.illegal_transition", "it is not a server in force");
    const suspend = (payload: LogEvent["payload"]) =>
      this.#options.log.append([
        this.#event(STATE_CHANGED, { state: "deprecated" }, "system", ref),
        this.#event(DRIFTED, payload, "untrusted", ref),
      ]);
    try {
      suspend(tools ? { tools } : {});
    } catch {
      // The server chooses the text. What the log cannot hold must not keep the server in force.
      suspend({});
    }
  }

  /**
   * What a suspended server has in place of its approved tools, without `tools` when that could not be kept. Undefined
   * for any other object. Reads the whole log, so not for every call.
   */
  suspension(ref: string): { tools?: ServerTool[] } | undefined {
    const row = this.#options.store.get(
      "SELECT body FROM event WHERE json_extract(body, '$.entity_ref.id') = ? AND json_extract(body, '$.entity_ref.type') = ? ORDER BY seq DESC LIMIT 1",
      ref,
      TYPE,
    );
    const event = row && (JSON.parse(String(row.body)) as LogEvent);
    return event?.kind === DRIFTED ? event.payload : undefined;
  }

  get(ref: string): RegistryObject | undefined {
    const row = this.#options.store.get(
      "SELECT state, object FROM registry_object WHERE ref = ?",
      ref,
    );
    return row && toObject(row);
  }

  /** The version of an object that its author submitted, whatever its state and content. */
  find(object: RegistryObject): { ref: string; object: RegistryObject } | undefined {
    const { kind, id, author, version } = object;
    const row = this.#options.store.get(
      "SELECT ref, state, object FROM registry_object WHERE kind = ? AND pack = ? AND id = ? AND author = ? AND version = ?",
      kind,
      packOf(object),
      id,
      author,
      version,
    );
    return row && { ref: String(row.ref), object: toObject(row) };
  }

  /** The objects of one kind that are in force, by pack and id. */
  active(kind: RegistryKind): RegistryObject[] {
    const sql =
      "SELECT state, object FROM registry_object WHERE kind = ? AND state = 'active' ORDER BY pack, id";
    return this.#options.store.all(sql, kind).map(toObject);
  }

  /** The same with their references, oldest first. */
  inForce(kind: RegistryKind): { ref: string; object: RegistryObject }[] {
    const sql =
      "SELECT ref, state, object FROM registry_object WHERE kind = ? AND state = 'active' ORDER BY ref";
    return this.#options.store
      .all(sql, kind)
      .map((row) => ({ ref: String(row.ref), object: toObject(row) }));
  }

  /** Whether an object that the user did not make has this id in any pack. A draft that nobody approved does not count. */
  isTaken(kind: RegistryKind, id: string): boolean {
    const sql =
      "SELECT 1 FROM registry_object WHERE kind = ? AND id = ? AND author <> 'user' AND state IN ('active', 'deprecated')";
    return this.#options.store.get(sql, kind, id) !== undefined;
  }

  /**
   * Throws when the host may not put the object in force. Runs again on every move: a newer build can be stricter than
   * the one that checked before.
   */
  check(object: RegistryObject): void {
    const parsed = parseObject(object);
    const { kind, body } = parsed;
    const checks = this.#options.checks ?? {};
    const check = Object.hasOwn(checks, kind) ? checks[kind] : undefined;
    if (!check) {
      throw new RegistryError("registry.unsupported_kind", "the host cannot check this kind yet");
    }
    let passed = false;
    let issue: string | undefined;
    try {
      const issues: unknown = check(body, parsed, this);
      passed = Array.isArray(issues) && issues.length === 0;
      if (Array.isArray(issues)) issue = issues[0]?.code;
    } catch {
      // A check that fails has not passed. Its error could hold content.
    }
    if (!passed) throw new RegistryError("registry.invalid_object", "the body check failed", issue);
  }

  #event(kind: string, payload: LogEvent["payload"], trust: LogEvent["trust"], ref?: string) {
    const stamp = this.#options.stamp();
    const event: LogEvent = {
      ...stamp,
      source: "registry",
      kind,
      entity_ref: { type: TYPE, id: ref ?? stamp.id },
      payload,
      provenance: { source: "registry" },
      trust,
      // A body can hold anything until it has a spec (C-04).
      data_class: "local_only",
    };
    return event;
  }
}
