import type { LogEvent } from "@hn/spec-schema";
import type { Store } from "./sqlite";

/** The most bytes that one event or one row may take, so that replay can always hold a page of them. */
export const MAX_BYTES = 256 * 1024;

/** Names go into SQL text, so they are constants in the code, never data. */
export interface StateTable {
  name: string;
  /** The columns that the state hash covers. */
  columns: readonly string[];
  /** Some of `columns`, unique together and never NULL. They give the rows one order. */
  key: readonly string[];
}

/** Builds state tables from events, and from nothing else: no clock, no randomness, no other table. */
export interface Projector {
  tables: readonly StateTable[];
  handles(kind: string): boolean;
  /** Throws `store.event_refused` when the event does not fit the state, or a row would exceed `MAX_BYTES`. */
  apply(store: Store, event: LogEvent): void;
}

/** JSON with sorted keys, so that equal values have equal text. */
export function canonicalJson(value: unknown): string {
  const sort = (v: unknown): unknown => {
    if (typeof v !== "object" || v === null) return v;
    if (Array.isArray(v)) return v.map(sort);
    const entries = Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1));
    return Object.fromEntries(entries.map(([k, x]) => [k, sort(x)]));
  };
  return JSON.stringify(sort(value));
}

/** The issue codes only: a path can hold keys from the payload (C-26). */
export const issueCodes = (issues: readonly { code: string }[]): string =>
  [...new Set(issues.map((i) => i.code))].join(", ");
