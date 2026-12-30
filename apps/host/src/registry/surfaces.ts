/**
 * Registered queries and surfaces: their checks, and what a surface gives to the user's own client (ADR-0010). Reading
 * one writes nothing and starts nothing.
 */
import { lintSurface, type Shape, type SurfaceRegistry } from "@hn/spec-runtime";
import type { LocalResponse, Query, RegistryObject, Surface } from "@hn/spec-schema";
import { resultShape, validate, validateSurface } from "@hn/validate";
import { Records, type Result, type Store } from "../store/index";
import { RegistryError } from "./errors";
import type { BodyCheck, Registry } from "./index";
import { packOf, VENDOR_PACK } from "./projector";

type SurfaceAnswer = Extract<LocalResponse["result"], { status: "surface" }>;
type Active = Pick<Registry, "active">;

/** Of one answer. A client that reads slowly is dropped at 4 MiB, and other answers can be on their way to it. */
const MAX_ANSWER_BYTES = 2 * 1024 * 1024;

/** Only the app's own pack brings them: it is signed, and nobody has approved one of someone else (C-22, ADR-0050). */
const isOurs = (object: RegistryObject) =>
  object.author === "vendor" && packOf(object) === VENDOR_PACK;

function queryIn(body: unknown): Query | undefined {
  const result = validate("query", body);
  return result.ok ? (result.value as Query) : undefined;
}

/** The queries in force by id. */
function queriesOf(registry: Active): Map<string, Query> {
  return new Map(
    registry.active("query").flatMap((object) => {
      const query = isOurs(object) ? queryIn(object.body) : undefined;
      return query ? [[object.id, query] as const] : [];
    }),
  );
}

/** The surface in a body, or what is wrong with it. */
function surfaceIn(
  body: unknown,
  queries: ReadonlyMap<string, Query>,
): { ok: true; value: Surface } | { ok: false; codes: string[] } {
  const shapes = [...queries].map(([id, query]): [string, Shape] => [id, resultShape(query)]);
  // There is no command registry yet, so no surface can have a Button.
  const registry: SurfaceRegistry = {
    queries: Object.fromEntries(shapes),
    commands: new Set(),
  };
  const linted = lintSurface(body, { check: validateSurface, registry });
  if (!linted.ok) return { ok: false, codes: linted.findings.map(({ code }) => code) };
  // A query takes none yet, and would ignore them.
  const hasArgs = Object.values(linted.value.queries).some(({ args }) => args !== undefined);
  return hasArgs ? { ok: false, codes: ["query_args"] } : linted;
}

export const checkQuery: BodyCheck = (body, object) => {
  if (!isOurs(object)) return [{ code: "query.not_ours" }];
  return queryIn(body) ? [] : [{ code: "query.invalid_body" }];
};

export const checkSurface: BodyCheck = (body, object, registry) => {
  if (!isOurs(object)) return [{ code: "surface.not_ours" }];
  const surface = surfaceIn(body, queriesOf(registry));
  return surface.ok ? [] : surface.codes.map((code) => ({ code: `surface.${code}` }));
};

/**
 * The surface with this id and what its queries give at `now`. The caller must send it to the user's own client alone:
 * it holds data of every class (C-04).
 */
export function readSurface(
  registry: Active,
  store: Store,
  id: string,
  now: number,
): SurfaceAnswer | "not_found" | "too_large" {
  const object = registry.active("surface").find((o) => o.id === id && isOurs(o));
  if (!object) return "not_found";
  const queries = queriesOf(registry);
  const surface = surfaceIn(object.body, queries);
  // Checked again: this build can be stricter than the one that put it in force, and a query can have changed.
  if (!surface.ok) {
    throw new RegistryError("registry.invalid_object", "a surface in force fails its check");
  }

  const { version } = object;
  const as_of = new Date(now).toISOString();
  const answer: SurfaceAnswer = { status: "surface", id, version, body: object.body, results: {} };
  let bytes = Buffer.byteLength(JSON.stringify(answer));
  const records = new Records(store);
  /** Two names of a surface can stand for one query. */
  const done = new Map<string, Result>();
  for (const [name, { query }] of Object.entries(surface.value.queries)) {
    const result = done.get(query) ?? records.run(queries.get(query) as Query, now);
    done.set(query, result);
    const { data, dataClass: data_class } = result;
    const entry = { data, data_class, as_of };
    bytes += Buffer.byteLength(JSON.stringify({ [name]: entry }));
    if (bytes > MAX_ANSWER_BYTES) return "too_large";
    answer.results[name] = entry;
  }
  return answer;
}
