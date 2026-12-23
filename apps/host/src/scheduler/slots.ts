import type { Timing } from "./projector";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** Minutes and seconds are enough: no zone has had a finer offset. Throws a RangeError for an unknown zone. */
const formatIn = (timeZone: string) =>
  new Intl.DateTimeFormat("en-US", {
    timeZone,
    calendar: "gregory",
    numberingSystem: "latn",
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  });

/** The wall-clock time at `at`, written as if it were UTC. */
function wallTime(format: Intl.DateTimeFormat, at: number): number {
  const p = Object.fromEntries(format.formatToParts(at).map((x) => [x.type, Number(x.value)]));
  const { year = 0, month = 1, day = 1, hour = 0, minute = 0, second = 0 } = p;
  return Date.UTC(year, month - 1, day, hour, minute, second);
}

/** When the clocks show `wall`: the first time when they do so twice, and moved past the gap when they skip it. */
function instantOf(format: Intl.DateTimeFormat, wall: number): number {
  const guesses = [wall - DAY, wall + DAY].map((t) => wall - (wallTime(format, t) - t));
  const [before = wall] = guesses;
  const exact = guesses.filter((t) => wallTime(format, t) === wall);
  return exact.length > 0 ? Math.min(...exact) : before;
}

/** The daily slots around `at`, in order, from at least one before it to at least one after it. */
function dailySlots(timing: Extract<Timing, { daily_at: string }>, at: number): number[] {
  const format = formatIn(timing.time_zone);
  const [hours = 0, minutes = 0] = timing.daily_at.split(":").map(Number);
  const today = Math.floor(wallTime(format, at) / DAY) * DAY;
  return [-2, -1, 0, 1, 2].map((day) =>
    instantOf(format, today + day * DAY + (hours * 60 + minutes) * MINUTE),
  );
}

/** The first slot of a schedule that is set at `now`. */
export function firstSlot(timing: Timing, now: number): number {
  if ("every_minutes" in timing) return now + timing.every_minutes * MINUTE;
  return dailySlots(timing, now).find((t) => t > now) as number;
}

/** For a schedule due at `nextAt <= now`: the latest slot up to now, which stands for all missed ones, and the next. */
export function dueSlots(timing: Timing, nextAt: number, now: number) {
  if ("every_minutes" in timing) {
    const every = timing.every_minutes * MINUTE;
    const slot = nextAt + Math.floor((now - nextAt) / every) * every;
    return { slot, next: slot + every };
  }
  const latest = dailySlots(timing, now).findLast((t) => t <= now) as number;
  // New time zone data can move the slots; the one already announced still counts.
  return { slot: Math.max(nextAt, latest), next: firstSlot(timing, now) };
}
