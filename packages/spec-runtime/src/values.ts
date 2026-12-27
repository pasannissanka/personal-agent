import type { DataClass } from "@hn/spec-schema";

/** What a query gave, or one row of it. `data` is parsed JSON. */
export interface QueryResult {
  data: unknown;
  /** Of everything in `data` (C-04). */
  dataClass: DataClass;
  /** Set only when the data is old: the time it is from. */
  staleSince?: string;
}

/** Where a pointer starts: at the named results of a surface, or inside a List `item` at its row. */
export type Scope = { queries: Readonly<Record<string, QueryResult>> } | { row: QueryResult };

/** `T` is unknown, text or rows. A value has the data class of its query result, whatever the surface says (C-04). */
export type Reading<T> =
  | { state: "ready"; value: T; dataClass: DataClass }
  | { state: "stale"; value: T; dataClass: DataClass; staleSince: string }
  | { state: "missing" };

/** Like a Reading, but a result without rows is `empty`. That can be old news too. */
export type RowsReading = Reading<QueryResult[]> | { state: "empty"; staleSince?: string };

export const MISSING = { state: "missing" } as const;

/** The own value under a key. Never an inherited one, never a getter, and of a list only its entries. */
export function ownValue(value: unknown, key: string): unknown {
  if (typeof value !== "object" || value === null) return undefined;
  if (Array.isArray(value) && !/^(?:0|[1-9][0-9]*)$/.test(key)) return undefined;
  return Object.getOwnPropertyDescriptor(value, key)?.value;
}

/** The parts of a JSON Pointer (RFC 6901), or undefined when it is not one or names nothing. */
export function partsOf(path: string): string[] | undefined {
  if (!/^(?:\/(?:[^~/]|~[01])*)+$/.test(path)) return undefined;
  return path
    .slice(1)
    .split("/")
    .map((part) => part.replaceAll("~1", "/").replaceAll("~0", "~"));
}

/** Read what the parts of a pointer lead to. Null counts as not there. */
export function readParts(scope: Scope, parts: readonly string[]): Reading<unknown> {
  let source: QueryResult | undefined;
  let rest = parts;
  if ("row" in scope) source = scope.row;
  else {
    source = ownValue(scope.queries, parts[0] ?? "") as QueryResult | undefined;
    rest = parts.slice(1);
  }
  if (source === undefined) return MISSING;
  let value = source.data;
  for (const part of rest) value = ownValue(value, part);
  if (value === undefined || value === null) return MISSING;
  const { dataClass, staleSince } = source;
  return staleSince === undefined
    ? { state: "ready", value, dataClass }
    : { state: "stale", value, dataClass, staleSince };
}

/** Read the value that a pointer of a surface leads to. */
export function readValue(scope: Scope, path: string): Reading<unknown> {
  const parts = partsOf(path);
  return parts === undefined ? MISSING : readParts(scope, parts);
}

/** Read a list, each row as the scope of a List `item`. What is not a list is `missing`. */
export function readRows(scope: Scope, path: string): RowsReading {
  const read = readValue(scope, path);
  if (read.state === "missing" || !Array.isArray(read.value)) return MISSING;
  const old = read.state === "stale" ? { staleSince: read.staleSince } : {};
  if (read.value.length === 0) return { state: "empty", ...old };
  const { dataClass } = read;
  return { ...read, value: read.value.map((data: unknown) => ({ data, dataClass, ...old })) };
}
