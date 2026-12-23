import { isDeepStrictEqual } from "node:util";
import type { LogEvent } from "@hn/spec-schema";
import { canonicalJson, type Projector, type Store } from "../store/index";

export type ScheduleErrorCode =
  "schedule.invalid_event" | "schedule.invalid_timing" | "schedule.unknown";

/** Messages never hold a name or a timing (C-26). */
export class ScheduleError extends Error {
  override readonly name = "ScheduleError";
  readonly code: ScheduleErrorCode;

  constructor(code: ScheduleErrorCode, detail: string) {
    super(`${code}: ${detail}`);
    this.code = code;
  }
}

/** Every so many minutes, or at a wall-clock time each day in an IANA time zone. */
export type Timing = { every_minutes: number } | { daily_at: string; time_zone: string };

export const TYPE = "schedule";
export const SET = "schedule.set";
export const FIRED = "schedule.fired";
export const REMOVED = "schedule.removed";

const NAME = /^[a-z][a-z0-9_.-]{0,63}$/;
const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
/** An offset such as +05:30 is no zone name, although Intl takes it. */
const ZONE = /^[A-Za-z][A-Za-z0-9_+/-]{0,63}$/;
const MAX_MINUTES = 7 * 24 * 60;

const invalid = (reason: string) => new ScheduleError("schedule.invalid_event", reason);

const isTime = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

export const isName = (value: unknown): value is string =>
  typeof value === "string" && NAME.test(value);

function fields(value: unknown, keys: readonly string[]): Record<string, unknown> | null {
  const isObject = typeof value === "object" && value !== null;
  if (!isObject || !isDeepStrictEqual(Object.keys(value).sort(), [...keys].sort())) return null;
  return value as Record<string, unknown>;
}

/** The shape only. Whether a time zone exists depends on the machine, so replay must not ask. */
export function isTiming(value: unknown): value is Timing {
  const every = fields(value, ["every_minutes"])?.every_minutes;
  if (every !== undefined) return isTime(every) && every >= 1 && every <= MAX_MINUTES;
  const daily = fields(value, ["daily_at", "time_zone"]);
  if (typeof daily?.daily_at !== "string" || typeof daily.time_zone !== "string") return false;
  return TIME.test(daily.daily_at) && ZONE.test(daily.time_zone);
}

function set(store: Store, event: LogEvent): void {
  const payload = fields(event.payload, ["name", "timing", "next_at"]);
  const { name, timing, next_at } = payload ?? {};
  const valid = event.entity_ref.id === event.id && isName(name) && isTiming(timing);
  if (!valid || !isTime(next_at)) throw invalid("not a schedule");
  store.run("DELETE FROM schedule WHERE name = ?", name);
  const sql = "INSERT INTO schedule (id, name, timing, next_at) VALUES (?, ?, ?, ?)";
  store.run(sql, event.id, name, canonicalJson(timing), next_at);
}

function fired(store: Store, event: LogEvent): void {
  const { slot, next_at } = fields(event.payload, ["slot", "next_at"]) ?? {};
  if (!isTime(slot) || !isTime(next_at) || next_at <= slot) throw invalid("not a firing");
  const { id } = event.entity_ref;
  // Else one slot could fire twice.
  if (!store.get("SELECT 1 FROM schedule WHERE id = ? AND next_at <= ?", id, slot)) {
    throw invalid("no schedule is due at this slot");
  }
  store.run("UPDATE schedule SET next_at = ? WHERE id = ?", next_at, id);
}

function removed(store: Store, event: LogEvent): void {
  if (!fields(event.payload, [])) throw invalid("a removal has no payload");
  const { id } = event.entity_ref;
  if (!store.get("SELECT 1 FROM schedule WHERE id = ?", id)) throw invalid("no such schedule");
  store.run("DELETE FROM schedule WHERE id = ?", id);
}

const APPLY = { [SET]: set, [FIRED]: fired, [REMOVED]: removed } as const;
export type ScheduleEventKind = keyof typeof APPLY;

/** Every next slot is in the events, so replay needs no clock and no time zone data (ADR-0040). */
export const scheduleProjector: Projector = {
  tables: [{ name: "schedule", columns: ["id", "name", "timing", "next_at"], key: ["id"] }],
  handles: (kind) => Object.hasOwn(APPLY, kind),
  apply(store, event) {
    if (event.entity_ref.type !== TYPE) throw invalid("the reference has another type");
    if (event.trust !== "system") throw invalid("only the host sets and fires schedules");
    if (event.data_class !== "local_only") throw invalid("a schedule is local_only");
    APPLY[event.kind as ScheduleEventKind](store, event);
  },
};
