/**
 * hostd module `scheduler`: says which schedules are due. Owning workstream: WS02. Constraints: C-01, C-04.
 * Architecture: docs/architecture/06-data-model.md, ADR-0040 (see CONSTRAINTS.md for rules).
 */
import { isDeepStrictEqual } from "node:util";
import type { LogEvent } from "@hn/spec-schema";
import type { EventLog, Row, Store } from "../store/index";
import {
  FIRED,
  isName,
  isTiming,
  REMOVED,
  ScheduleError,
  type ScheduleEventKind,
  SET,
  type Timing,
  TYPE,
} from "./projector";
import { dueSlots, firstSlot } from "./slots";

export { ScheduleError, type ScheduleErrorCode, scheduleProjector, type Timing } from "./projector";

export interface Schedule {
  id: string;
  name: string;
  timing: Timing;
  /** The next slot, in epoch milliseconds. */
  nextAt: number;
}

export interface Firing {
  id: string;
  name: string;
  /** When it was due, in epoch milliseconds. Long before now when the machine slept. */
  slot: number;
}

export interface SchedulerOptions {
  store: Store;
  /** The log of `store`, with `scheduleProjector` among its projectors. */
  log: EventLog;
  /** A new id and time for each event. */
  stamp: () => Pick<LogEvent, "id" | "clock">;
  /** Epoch milliseconds. */
  now: () => number;
  /** Called at each tick for a due schedule whose time zone this machine does not know. It cannot fire. */
  onUnusable: (id: string) => void;
}

const toSchedule = (row: Row): Schedule => ({
  id: String(row.id),
  name: String(row.name),
  timing: JSON.parse(String(row.timing)) as Timing,
  nextAt: Number(row.next_at),
});

export class Scheduler {
  readonly #options: SchedulerOptions;

  constructor(options: SchedulerOptions) {
    this.#options = options;
  }

  /**
   * Creates the schedule, or replaces the one with this name. The same timing again changes nothing, so the host can
   * set its schedules at every start without losing a slot that it missed.
   */
  set(name: string, timing: Timing): Schedule {
    if (!isName(name) || !isTiming(timing)) {
      throw new ScheduleError("schedule.invalid_timing", "not a name and a timing");
    }
    const known = this.#get(name);
    if (known && isDeepStrictEqual(known.timing, { ...timing })) return known;
    let next_at: number;
    try {
      next_at = firstSlot(timing, this.#options.now());
    } catch {
      // The error would hold the zone.
      throw new ScheduleError("schedule.invalid_timing", "unknown time zone");
    }
    this.#append([{ kind: SET, payload: { name, timing, next_at } }]);
    return this.#get(name) as Schedule;
  }

  remove(name: string): void {
    const known = this.#get(name);
    if (!known) throw new ScheduleError("schedule.unknown", "there is no such schedule");
    this.#append([{ kind: REMOVED, payload: {}, id: known.id }]);
  }

  list(): Schedule[] {
    return this.#options.store.all("SELECT * FROM schedule ORDER BY name").map(toSchedule);
  }

  /**
   * Records and returns what is due. The host calls this often and acts on what it returns: a timer set for a slot
   * would not run on time after a sleep. Missed slots of one schedule give one firing, for the latest of them. A
   * firing is on disk before it is returned, so a crash can lose one but never repeat it (ADR-0040).
   */
  tick(): Firing[] {
    const { store, now: clock, onUnusable } = this.#options;
    const now = clock();
    const sql = "SELECT * FROM schedule WHERE next_at <= ? ORDER BY next_at, id";
    const due = store.all(sql, now).flatMap((row) => {
      const { id, name, timing, nextAt } = toSchedule(row);
      try {
        return [{ id, name, ...dueSlots(timing, nextAt, now) }];
      } catch {
        // Set on a machine that knows the zone. It must not stop the others, and the error would hold the zone.
        onUnusable(id);
        return [];
      }
    });
    this.#append(
      due.map(({ id, slot, next }) => ({ kind: FIRED, payload: { slot, next_at: next }, id })),
    );
    return due.map(({ id, name, slot }) => ({ id, name, slot }));
  }

  #get(name: string): Schedule | undefined {
    const row = this.#options.store.get("SELECT * FROM schedule WHERE name = ?", name);
    return row && toSchedule(row);
  }

  #append(changes: { kind: ScheduleEventKind; payload: LogEvent["payload"]; id?: string }[]): void {
    const { log, stamp } = this.#options;
    const events = changes.map(({ kind, payload, id }): LogEvent => {
      const at = stamp();
      return {
        ...at,
        source: "scheduler",
        kind,
        entity_ref: { type: TYPE, id: id ?? at.id },
        payload,
        provenance: { source: "scheduler" },
        trust: "system",
        data_class: "local_only",
      };
    });
    // The log skips an event that it already has, and nothing would have changed.
    if (log.append(events) !== events.length) {
      throw new ScheduleError("schedule.invalid_event", "the stamp was used before");
    }
  }
}
