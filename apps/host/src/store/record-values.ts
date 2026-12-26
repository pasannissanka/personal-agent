/** The fields of each entity type, and how `query` compares their values (docs/architecture/04-tools-permissions-hooks.md). */
import { type CORE_ENTITIES, DATA_CLASS_KEY, DataClass, type QueryToolArgs } from "@hn/spec-schema";
import calendarEvent from "@hn/specs/entity-calendar-event.schema.json";
import document from "@hn/specs/entity-document.schema.json";
import goal from "@hn/specs/entity-goal.schema.json";
import metric from "@hn/specs/entity-metric.schema.json";
import person from "@hn/specs/entity-person.schema.json";
import place from "@hn/specs/entity-place.schema.json";
import planBlock from "@hn/specs/entity-plan-block.schema.json";
import post from "@hn/specs/entity-post.schema.json";
import task from "@hn/specs/entity-task.schema.json";
import transaction from "@hn/specs/entity-transaction.schema.json";
import trip from "@hn/specs/entity-trip.schema.json";

type Condition = NonNullable<QueryToolArgs["where"]>[number];
type EntityType = keyof typeof CORE_ENTITIES;

/** Compared part by part. */
type Parts = readonly (number | string)[];
interface Key {
  readonly sign: number;
  readonly parts: Parts;
}

export interface Field {
  /** The most private class anywhere in it (C-04). */
  readonly dataClass: DataClass;
  /** Gives equal keys for equal values, and keys in the order of the values. */
  readonly keyOf: (value: unknown) => Key;
}

const SCHEMAS: Record<EntityType, { properties: object }> = {
  calendar_event: calendarEvent,
  document,
  goal,
  metric,
  person,
  place,
  plan_block: planBlock,
  post,
  task,
  transaction,
  trip,
};
const DECIMAL = transaction.properties.amount.pattern;

/** Upper case makes more letters equal than lower case does: both forms of the Greek sigma, for example. */
const fold = (text: string) => text.normalize("NFC").toUpperCase();
/** Without the zeros at the end. No regex: that took half a minute for 200,000 zeros with a 1 behind them. */
function trimEnd(digits: string): string {
  let end = digits.length;
  while (digits[end - 1] === "0") end--;
  return digits.slice(0, end);
}

const plainKey = (value: unknown): Key => ({
  sign: 1,
  parts: [typeof value === "string" ? fold(value) : Number(value)],
});

/** The instant. `Date` drops what is finer than a millisecond, so the fraction stays text. */
function timeKey(value: unknown): Key {
  const [, seconds = "", fraction = "", offset = ""] =
    /^([^.Z+]{19})(?:\.(\d+))?(.+)$/.exec(String(value)) ?? [];
  return { sign: 1, parts: [Date.parse(seconds + offset), trimEnd(fraction)] };
}

/** Exact, however many digits there are. */
function decimalKey(value: unknown): Key {
  const [, minus, digits = "", fraction = ""] = /^(-?)0*(\d*)\.?(\d*)$/.exec(String(value)) ?? [];
  const parts = [digits.length, digits, trimEnd(fraction)];
  const isZero = parts.every((part) => !part);
  return { sign: isZero ? 0 : minus ? -1 : 1, parts };
}

function classIn(schema: unknown): DataClass[] {
  if (typeof schema !== "object" || schema === null) return [];
  return Object.entries(schema).flatMap(([key, value]) =>
    key === DATA_CLASS_KEY ? [DataClass.parse(value)] : classIn(value),
  );
}

function toField(schema: { format?: string; pattern?: string }): Field {
  const found = classIn(schema);
  return {
    // A field without a class counts as the most private.
    dataClass: DataClass.options.find((c) => found.includes(c)) ?? "local_only",
    keyOf:
      schema.format === "date-time" ? timeKey : schema.pattern === DECIMAL ? decimalKey : plainKey,
  };
}

/** Maps, so that a name such as `constructor` finds nothing. */
export const FIELDS: ReadonlyMap<string, ReadonlyMap<string, Field>> = new Map(
  Object.entries(SCHEMAS).map(([type, { properties }]) => [
    type,
    new Map(Object.entries(properties).map(([name, schema]) => [name, toField(schema)])),
  ]),
);

export function compareKeys(a: Key, b: Key): number {
  if (a.sign !== b.sign) return a.sign - b.sign;
  const at = a.parts.findIndex((part, n) => part !== b.parts[n]);
  if (at < 0) return 0;
  return (a.parts[at] as string) < (b.parts[at] as string) ? -a.sign : a.sign;
}

const ORDERED: Record<string, (order: number) => boolean> = {
  eq: (order) => order === 0,
  ne: (order) => order !== 0,
  lt: (order) => order < 0,
  lte: (order) => order <= 0,
  gt: (order) => order > 0,
  gte: (order) => order >= 0,
};

/** Whether the value of a field meets the condition. `value` is undefined when the record lacks the field. */
export function matcher({ op, value: wanted }: Condition, { keyOf }: Field) {
  if (op === "contains") {
    const part = fold(String(wanted));
    return (value: unknown) =>
      value !== undefined && [value].flat().some((item) => fold(String(item)).includes(part));
  }
  const key = keyOf(wanted);
  return (value: unknown) => {
    if (value === undefined) return op === "ne";
    // A ref is asked for by the id that it points to.
    const own = typeof value === "object" ? (value as { id?: unknown } | null)?.id : value;
    return ORDERED[op]?.(compareKeys(keyOf(own), key)) ?? false;
  };
}
