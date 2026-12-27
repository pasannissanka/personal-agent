/** The moment a run starts, in the words of the user's own clock and calendar. */
import type { RunStarted } from "@hn/spec-schema";

/** What the machine says, which is the user's own. */
export interface Clock {
  /** Epoch milliseconds. */
  readonly now: number;
  /** An IANA name. */
  readonly timeZone: string;
}

export const machineClock = (): Clock => ({
  now: Date.now(),
  timeZone: new Intl.DateTimeFormat().resolvedOptions().timeZone,
});

function formatIn(timeZone: string): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    calendar: "gregory",
    numberingSystem: "latn",
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    timeZoneName: "longOffset",
  });
}

/** A zone that nobody knows, as from a wrong `TZ`, counts as UTC: the line then says so, and the run can start. */
function known(timeZone: string): [string, Intl.DateTimeFormat] {
  try {
    return [timeZone, formatIn(timeZone)];
  } catch {
    return ["Etc/UTC", formatIn("Etc/UTC")];
  }
}

export function startedAt({ now, timeZone }: Clock): RunStarted {
  const [time_zone, format] = known(timeZone);
  const p = Object.fromEntries(format.formatToParts(now).map((x) => [x.type, x.value]));
  // "GMT+05:30", and only "GMT" for no offset.
  const offset = p.timeZoneName?.slice(3) || "+00:00";
  const at = `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}${offset}`;
  return { at, time_zone };
}
