import { Timestamp, type UiFormat } from "@hn/spec-schema";
import { MISSING, partsOf, type Reading, readParts, type Scope } from "./values";

/** Whose way of writing: a BCP 47 locale such as `en-GB`, and an IANA time zone such as `Asia/Colombo`. */
export interface Region {
  locale: string;
  timeZone: string;
}

const AMOUNT = /^-?\d+(?:\.(\d+))?$/;
const CURRENCY = /^[A-Z]{3}$/;

/**
 * Write a value as text, or undefined when it does not fit the format. hostd and the clients run different engines, so
 * this uses only what they agree on: figures instead of names of months, codes instead of signs of currencies, `h` and
 * `min`, and one kind of space. `currency` is for `money` alone.
 */
export function formatValue(
  value: unknown,
  format: UiFormat | undefined,
  { locale, timeZone }: Region,
  currency?: unknown,
): string | undefined {
  const number = (n: number) =>
    new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(n);
  const moment = (options: Intl.DateTimeFormatOptions) =>
    Timestamp.safeParse(value).success
      ? new Intl.DateTimeFormat(locale, { ...options, timeZone }).format(new Date(value as string))
      : undefined;
  const write = (): string | undefined => {
    switch (format) {
      case undefined:
        if (typeof value === "string") return value;
        return Number.isFinite(value) ? evenSpaces(number(value as number)) : undefined;
      case "number":
        return Number.isFinite(value) ? evenSpaces(number(value as number)) : undefined;
      case "date":
        return evenSpaces(moment({ year: "numeric", month: "2-digit", day: "2-digit" }));
      case "time":
        return evenSpaces(moment({ hour: "2-digit", minute: "2-digit" }));
      case "duration":
        return Number.isFinite(value) ? evenSpaces(duration(value as number, number)) : undefined;
      case "money":
        return evenSpaces(money(value, currency, locale));
    }
  };
  try {
    return write();
  } catch {
    return undefined; // An unknown locale or time zone. A guess could show a wrong time.
  }
}

/** Engines differ in the space they put before AM or between thousands. */
const evenSpaces = <T extends string | undefined>(text: T) => text?.replace(/\s/g, "\u00a0") as T;

function duration(value: number, number: (n: number) => string): string {
  const all = Math.round(Math.abs(value));
  const [hours, minutes] = [Math.floor(all / 60), all % 60];
  const parts = [
    hours > 0 && `${number(hours)} h`,
    (minutes > 0 || hours === 0) && `${minutes} min`,
  ];
  return `${value < 0 && all > 0 ? "-" : ""}${parts.filter(Boolean).join(" ")}`;
}

/** Every decimal of the amount is shown: a rounded price would be a wrong one. */
function money(amount: unknown, currency: unknown, locale: string): string | undefined {
  if (typeof amount !== "string" || typeof currency !== "string") return undefined;
  const match = AMOUNT.exec(amount);
  if (!match || !CURRENCY.test(currency)) return undefined;
  const options = { style: "currency", currency, currencyDisplay: "code" } as const;
  const usual = new Intl.NumberFormat(locale, options).resolvedOptions().maximumFractionDigits ?? 2;
  const maximumFractionDigits = Math.max(usual, match[1]?.length ?? 0);
  // The text itself, not a number: a number would lose digits of a long amount.
  return new Intl.NumberFormat(locale, { ...options, maximumFractionDigits }).format(
    amount as `${number}`,
  );
}

/** Read the text that a component shows. A value that does not fit its format is `missing`. */
export function readText(
  scope: Scope,
  { path, format }: { path: string; format?: UiFormat | undefined },
  region: Region,
): Reading<string> {
  const parts = partsOf(path);
  if (parts === undefined) return MISSING;
  const read = readParts(scope, parts);
  if (read.state === "missing") return MISSING;
  // The field beside the amount. A pointer to a whole query result has none: beside it is another query.
  const beside =
    "row" in scope || parts.length > 1 ? [...parts.slice(0, -1), "currency"] : undefined;
  const currency = format === "money" && beside ? readParts(scope, beside) : MISSING;
  const text = formatValue(
    read.value,
    format,
    region,
    currency.state === "missing" ? undefined : currency.value,
  );
  return text === undefined ? MISSING : { ...read, value: text };
}
