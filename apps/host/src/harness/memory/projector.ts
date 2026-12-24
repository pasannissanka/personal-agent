/** Projects memory events into the `memory_entry` table and refuses the ones that break C-19. */
import { isDeepStrictEqual } from "node:util";
import type { LogEvent } from "@hn/spec-schema";
import type { Projector, Store } from "../../store/index";

export type MemoryErrorCode =
  | "memory.invalid_event"
  /** Empty, or longer than MAX_TEXT. */
  | "memory.invalid_text"
  /** MAX_LINES would be exceeded. */
  | "memory.full"
  /** No such entry, or not one that this caller may change. */
  | "memory.not_found";

/** Messages never hold anything from an entry (C-26). */
export class MemoryError extends Error {
  override readonly name = "MemoryError";
  readonly code: MemoryErrorCode;

  constructor(code: MemoryErrorCode, detail: string) {
    super(`${code}: ${detail}`);
    this.code = code;
  }
}

/** Lines of one owner's entries, for the active ones and for the candidates each (C-19). */
export const MAX_LINES = 200;
/** Characters of one entry. */
export const MAX_TEXT = 4096;

export const TYPE = "memory_entry";
export type MemoryEventKind = "memory.written" | "memory.promoted" | "memory.removed";

/** The owner of global memory. No agent has an empty name. */
export const GLOBAL = "";

const invalidEvent = (reason: string) => new MemoryError("memory.invalid_event", reason);
const linesIn = (text: string) => text.split(/\r\n|[\n\r\v\f\u0085\u2028\u2029]/).length;

function requireRoom(store: Store, owner: string, state: string, text: string): void {
  const same = "SELECT text FROM memory_entry WHERE owner = ? AND state = ?";
  const used = store.all(same, owner, state).map((row) => linesIn(String(row.text)));
  if (used.reduce((a, b) => a + b, linesIn(text)) > MAX_LINES) {
    throw new MemoryError("memory.full", `more than ${MAX_LINES} lines`);
  }
}

function write(store: Store, { entity_ref: { id }, trust, data_class, payload }: LogEvent): void {
  if (!isDeepStrictEqual(Object.keys(payload).sort(), ["owner", "run_id", "text"])) {
    throw invalidEvent("the payload has other keys");
  }
  const { owner, run_id, text } = payload;
  // Only the user writes without a run, and the user writes only global memory.
  const isBy = trust === "user" ? run_id === null && owner === GLOBAL : typeof run_id === "string";
  if (typeof owner !== "string" || !isBy) throw invalidEvent("this source may not write this");
  if (typeof text !== "string" || text.trim() === "" || text.length > MAX_TEXT) {
    throw new MemoryError("memory.invalid_text", `an entry has 1 to ${MAX_TEXT} characters`);
  }
  if (store.get("SELECT 1 FROM memory_entry WHERE id = ?", id)) throw invalidEvent("it exists");
  // What a run learned from somebody else, and anything global, has no effect before the user says so (C-19).
  const isActive = trust === "user" || (trust === "system" && owner !== GLOBAL);
  const state = isActive ? "active" : "candidate";
  requireRoom(store, owner, state, text);
  store.run(
    "INSERT INTO memory_entry (id, owner, state, text, data_class) VALUES (?, ?, ?, ?, ?)",
    id,
    owner,
    state,
    text,
    data_class,
  );
}

function change(store: Store, event: LogEvent): void {
  const { id } = event.entity_ref;
  if (Object.keys(event.payload).length > 0) throw invalidEvent("the payload has other keys");
  const entry = store.get("SELECT * FROM memory_entry WHERE id = ?", id);
  const isRemoval = event.kind === "memory.removed";
  if (!entry || (!isRemoval && entry.state !== "candidate")) {
    throw new MemoryError("memory.not_found", "there is no such entry");
  }
  // The other events carry the class of the entry too, because the id alone says little.
  if (event.data_class !== entry.data_class) throw invalidEvent("the entry has another class");
  if (isRemoval) {
    const isOwn = entry.owner !== GLOBAL;
    const mayRemove =
      event.trust === "user" ||
      (isOwn && (event.trust === "system" || entry.state === "candidate"));
    if (!mayRemove) throw invalidEvent("this source may not remove it");
    store.run("DELETE FROM memory_entry WHERE id = ?", id);
    return;
  }
  if (event.trust !== "user") throw invalidEvent("only the user promotes");
  requireRoom(store, String(entry.owner), "active", String(entry.text));
  store.run("UPDATE memory_entry SET state = 'active' WHERE id = ?", id);
}

const KINDS: readonly string[] = [
  "memory.written",
  "memory.promoted",
  "memory.removed",
] satisfies MemoryEventKind[];

export const memoryProjector: Projector = {
  tables: [
    {
      name: "memory_entry",
      columns: ["id", "owner", "state", "text", "data_class"],
      key: ["id"],
    },
  ],
  handles: (kind) => KINDS.includes(kind),
  apply(store, event) {
    if (event.entity_ref.type !== TYPE) throw invalidEvent("the reference has another type");
    if (event.kind === "memory.written") write(store, event);
    else change(store, event);
  },
};
