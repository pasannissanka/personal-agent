/** What `hn status` says about the budget for paid model calls (ADR-0047). It decides nothing: the gateway does. */
import type { LocalResult } from "../transport/index";

type Budget = NonNullable<Extract<LocalResult, { status: "host" }>["budget"]>;
type Part = Budget["window" | "week"];

/** Whole cents. Rounds away what is only an error of the sum, so that 1.1 is not a part of a cent more than 110. */
const cents = (usd: number, round: (value: number) => number) =>
  round(Number((usd * 100).toFixed(6)));
const inCents = (value: number) => `$${(value / 100).toFixed(2)}`;
/** As the user set it, also below a cent. */
const asSet = (usd: number) => (Number(usd.toFixed(2)) === usd ? `$${usd.toFixed(2)}` : `$${usd}`);

/** Never more than there is. At nothing the gateway refuses, and only there. */
function left(limit: number, spent: number): string {
  if (!(spent < limit)) return "nothing left";
  const whole = cents(limit - spent, Math.floor);
  return whole === 0 ? "less than $0.01 left" : `${inCents(whole)} left`;
}

/** On the clock and in the time zone of who reads it. In two parts, because each OS joins them in its own way. */
export function localTime(at: string): string {
  const time = new Date(at);
  const day = time.toLocaleDateString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
  });
  const hour = { hour: "2-digit", minute: "2-digit", timeZoneName: "short" } as const;
  return `${day}, ${time.toLocaleTimeString("en-GB", hour)}`;
}

function line(name: string, part: Part, isOver = false): string {
  const { limit_usd: limit, spent_usd: spent, resets_at } = part;
  if (typeof resets_at !== "string") {
    const next = limit && !isOver ? `; the next paid call opens one with ${asSet(limit)}` : "";
    return `  ${name}: none is open${next}`;
  }
  const used = `${inCents(cents(spent, Math.ceil))} spent`;
  const rest = limit === null ? "no budget" : `${left(limit, spent)} of ${asSet(limit)}`;
  return `  ${name}: ${used}, ${rest}, resets ${localTime(resets_at)}`;
}

export function budgetLines(budget: Budget | undefined): string[] {
  if (!budget) return ["budget: hostd does not tell"];
  const { window, week } = budget;
  const missing = [
    ...(window.limit_usd ? [] : ["8 hours"]),
    ...(week.limit_usd ? [] : ["the week"]),
  ];
  // Then no paid call opens a window.
  const isOver = !(week.spent_usd < (week.limit_usd ?? 0));
  const lines = [line("8-hour window", window, isOver), line("week", week)];
  if (missing.length === 0) return ["budget for paid models:", ...lines];
  const off = `budget: none is set for ${missing.join(" and ")}, so paid calls are off`;
  // What was spent before the budget was taken away still counts.
  return window.spent_usd + week.spent_usd > 0 ? [off, ...lines] : [off];
}
