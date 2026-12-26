/**
 * hostd module `harness/memory`: notes of the agents and of the user. Owning workstream: WS02. Constraints: C-04, C-19.
 * Architecture: docs/architecture/03-context-and-memory.md, ADR-0013 (see CONSTRAINTS.md for rules).
 */
import { DataClass, type LogEvent } from "@hn/spec-schema";
import type { EventLog, Row, Store } from "../../store/index";
import type { RunRecord, ToolResult } from "../dispatch/index";
import { GLOBAL, MemoryError, type MemoryEventKind, TYPE } from "./projector";

export {
  MAX_LINES,
  MAX_TEXT,
  MemoryError,
  type MemoryErrorCode,
  memoryProjector,
} from "./projector";

export interface MemoryEntry {
  id: string;
  /** The agent whose note it is. Null for global memory. */
  owner: string | null;
  /** A candidate has no effect until the user promotes it. */
  state: "active" | "candidate";
  text: string;
  dataClass: DataClass;
}

export interface MemoryOptions {
  store: Store;
  /** The log of `store`, with `memoryProjector` among its projectors. */
  log: EventLog;
  /** A new id and time for each event. */
  stamp: () => Pick<LogEvent, "id" | "clock">;
}

/** From most to least private. */
const CLASSES = DataClass.options;

/** Characters of the notes in a context, about 1,200 and 2,000 tokens. Older notes than fit are left out. */
export const MAX_HOME = 5000;
export const MAX_NOTES = 8000;

/** Notes for a context, oldest first. */
export interface ContextLayer {
  entries: string[];
  /** How many older ones are left out because of the size. Notes that the run may not see are not counted. */
  left_out: number;
}

export interface MemoryLayers {
  /** L1, HOME.md: the active global notes. */
  home?: ContextLayer;
  /** The agent's own part of L2, MEMORY.md: its active notes. */
  notes?: ContextLayer;
  /** The most private class in them. */
  dataClass: DataClass;
}

const toEntry = (row: Row): MemoryEntry => ({
  id: String(row.id),
  owner: row.owner === GLOBAL ? null : String(row.owner),
  state: row.state as MemoryEntry["state"],
  text: String(row.text),
  dataClass: row.data_class as DataClass,
});
/** Those that a reader with this clearance may see (C-04). */
const upTo = (clearance: DataClass) => {
  const mayRead = CLASSES.slice(CLASSES.indexOf(clearance));
  return ({ dataClass }: MemoryEntry) => mayRead.includes(dataClass);
};
const classOf = (entries: readonly MemoryEntry[]): DataClass =>
  CLASSES.find((c) => entries.some(({ dataClass }) => dataClass === c)) ?? "shareable";

/** The newest entries that fit, in one piece: what is left out is older than all of them. */
function newest(entries: readonly MemoryEntry[], max: number): MemoryEntry[] {
  let size = 0;
  const tooMuch = entries.findLastIndex(({ text }) => {
    size += text.length;
    return size > max;
  });
  return entries.slice(tooMuch + 1);
}

const notFound = () => new MemoryError("memory.not_found", "there is no such entry");

/** Entries leave only for an agent, as a tool result or in its context, which agentd fences as data (C-29), or to the user. */
export class Memory {
  readonly #options: MemoryOptions;

  constructor(options: MemoryOptions) {
    this.#options = options;
  }

  /**
   * A note of the run's agent, or of global memory. It is a candidate when the run may have read untrusted content
   * (C-19), and always when it is global. It is as private as the most private thing the run has seen (C-04).
   */
  write(run: RunRecord, entry: { text: string; global?: boolean }): MemoryEntry {
    const owner = entry.global ? GLOBAL : run.agent;
    const payload = { owner, run_id: run.id, text: entry.text };
    return this.#write(payload, run.untrusted ? "untrusted" : "system", run.mark);
  }

  /** What the run's agent may read: its own and the global entries, up to the run's clearance. */
  view(run: RunRecord): ToolResult {
    const entries = this.list()
      .filter(({ owner }) => owner === null || owner === run.agent)
      .filter(upTo(run.scope.dataClearance));
    const isTrusted = entries.every(({ state }) => state === "active");
    return {
      status: "ok",
      content: {
        entries: entries.map(({ id, owner, state, text }) => ({ id, owner, state, text })),
      },
      dataClass: classOf(entries),
      ...(isTrusted && { trusted: true }),
    };
  }

  /**
   * What every run of an agent starts with, up to this clearance. Never a candidate: the user has not agreed to it, or
   * it can come from somebody else (C-19).
   */
  layers(agent: string, clearance: DataClass): MemoryLayers {
    const active = this.list()
      .filter(({ state }) => state === "active")
      .filter(upTo(clearance));
    const pick = (owner: string | null, max: number) => {
      const all = active.filter((entry) => entry.owner === owner);
      const kept = newest(all, max);
      const layer = { entries: kept.map(({ text }) => text), left_out: all.length - kept.length };
      return { kept, layer };
    };
    const home = pick(null, MAX_HOME);
    const notes = pick(agent, MAX_NOTES);
    return {
      ...(home.kept.length > 0 && { home: home.layer }),
      ...(notes.kept.length > 0 && { notes: notes.layer }),
      dataClass: classOf([...home.kept, ...notes.kept]),
    };
  }

  /** Removes a note of the run's own agent. A run that may have read untrusted content can remove only candidates. */
  remove(run: RunRecord, id: string): void {
    const entry = this.#get(id);
    if (entry?.owner !== run.agent || (run.untrusted && entry.state === "active")) throw notFound();
    this.#append("memory.removed", id, {}, run.untrusted ? "untrusted" : "system", entry.dataClass);
  }

  /** Everything, for the user. The caller of this and of the next three has authenticated the user. */
  list(): MemoryEntry[] {
    return this.#options.store.all("SELECT * FROM memory_entry ORDER BY id").map(toEntry);
  }

  /** Global memory, in the user's own words. It is active at once. */
  add(text: string, dataClass: DataClass): MemoryEntry {
    return this.#write({ owner: GLOBAL, run_id: null, text }, "user", dataClass);
  }

  promote(id: string): MemoryEntry {
    const entry = this.#get(id);
    if (!entry) throw notFound();
    this.#append("memory.promoted", id, {}, "user", entry.dataClass);
    return { ...entry, state: "active" };
  }

  discard(id: string): void {
    const entry = this.#get(id);
    if (!entry) throw notFound();
    this.#append("memory.removed", id, {}, "user", entry.dataClass);
  }

  #get(id: string): MemoryEntry | undefined {
    const row = this.#options.store.get("SELECT * FROM memory_entry WHERE id = ?", id);
    return row && toEntry(row);
  }

  #write(payload: LogEvent["payload"], trust: LogEvent["trust"], dataClass: DataClass) {
    const id = this.#append("memory.written", undefined, payload, trust, dataClass);
    return this.#get(id) as MemoryEntry;
  }

  #append(
    kind: MemoryEventKind,
    ref: string | undefined,
    payload: LogEvent["payload"],
    trust: LogEvent["trust"],
    dataClass: DataClass,
  ): string {
    const at = this.#options.stamp();
    const id = ref ?? at.id;
    const event: LogEvent = {
      ...at,
      source: "memory",
      kind,
      entity_ref: { type: TYPE, id },
      payload,
      provenance: { source: "memory" },
      trust,
      data_class: dataClass,
    };
    // The log skips an event that it already has.
    if (this.#options.log.append([event]) !== 1) {
      throw new MemoryError("memory.invalid_event", "the stamp was used before");
    }
    return id;
  }
}
