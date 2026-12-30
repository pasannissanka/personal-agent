// Registered queries and surfaces on a real store: what may come into force, what is read, and that reading does nothing else.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { redact } from "@hn/log";
import {
  type LocalResponse,
  type LogEvent,
  QUERY_FIELDS,
  type Query,
  type RegistryAuthor,
} from "@hn/spec-schema";
import { createRng, FakeClock, makeEntity, readFixtureJson, ulid } from "@hn/testkit";
import { validate } from "@hn/validate";
import { EventLog, entityProjector, openStore, Records, type Store } from "../store";
import { startOfDay } from "../store/records";
import { installPack, nodeChecks } from "./core-pack";
import { contentHash, Registry, readSurface, registryProjector } from "./index";

type Json = Record<string, unknown>;
type SurfaceAnswer = Extract<LocalResponse["result"], { status: "surface" }>;

const undo: (() => void)[] = [];
afterEach(() => {
  for (const f of undo.splice(0).reverse()) f();
});
// Bun tests run in UTC, where a UTC day would pass for a local one.
const zone = process.env.TZ;
beforeAll(() => {
  process.env.TZ = "Europe/Berlin";
});
afterAll(() => {
  process.env.TZ = zone ?? "Etc/UTC";
});

const rng = createRng("surfaces");
const clock = new FakeClock();
const NOW = Date.parse("2026-03-10T12:00:00+01:00");
const HOST_SET = ["id", "data_class", "trust", "provenance", "created_at", "updated_at"];

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "hn-surfaces-"));
  undo.push(() => rmSync(dir, { recursive: true, force: true }));
  const platform = { databaseKey: async () => redact(new Uint8Array(32).fill(7)) };
  const store = await openStore({ path: join(dir, "node.db"), platform });
  undo.push(() => store.close());
  const log = new EventLog(store, [registryProjector, entityProjector]);
  const stamp = () => {
    clock.advance(1000);
    return {
      id: ulid(rng, clock),
      clock: { physical: clock.now(), logical: 0, node: "node-test" },
    };
  };
  const registry = new Registry({ store, log, stamp, checks: nodeChecks(() => new Set()) });
  const object = (
    kind: "query" | "surface",
    id: string,
    body: unknown,
    { version = "1.0.0", author = "vendor" as RegistryAuthor, pack = "core" } = {},
  ) => {
    const claim = { kind, id, version, author, ...(pack && { pack }), body: body as Json };
    return { ...claim, state: "draft" as const, content_hash: contentHash(claim) };
  };
  const put = (type: string, over: Json = {}, data_class: string = "pseudonymizable") => {
    const made = Object.entries({ ...makeEntity(type as "task", { seed: "surface" }), ...over });
    const payload = Object.fromEntries(
      made.filter(([key, value]) => !HOST_SET.includes(key) && value !== undefined),
    );
    const s = stamp();
    const event = {
      ...s,
      source: "test",
      kind: `${type}.created`,
      entity_ref: { type, id: s.id },
      payload,
      provenance: { source: "testkit" },
      trust: "user",
      data_class,
    };
    log.append([event as LogEvent]);
    return s.id;
  };
  const read = (id = "today", now = NOW) => readSurface(registry, store, id, now);
  const run = (query: Query, now = NOW) => new Records(store).run(query, now);
  return { store, registry, object, put, read, run };
}

const COUNT: Query = { type: "task", totals: { count: { op: "count" } } };
const OPEN: Query = { type: "task", rows: { fields: ["title"], limit: 500 } };
/** One Stat for each query, of its total `count`. */
const counts = (queries: Record<string, string>, over: Json = {}) => ({
  catalog: "homenode.core@1",
  title: "Today",
  root: "all",
  components: [
    { component: "Stack", id: "all", children: Object.keys(queries) },
    ...Object.keys(queries).map((name) => ({
      component: "Stat",
      id: name,
      label: "Open",
      value: { path: `/${name}/count` },
    })),
  ],
  queries: Object.fromEntries(Object.entries(queries).map(([name, query]) => [name, { query }])),
  ...over,
});
const codeOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    const { code, issue } = error as { code: string; issue?: string };
    return issue ?? code;
  }
  return "no error";
};
const ok = (answer: unknown) => {
  expect(answer).toMatchObject({ status: "surface" });
  return answer as SurfaceAnswer;
};

describe("what comes into force", () => {
  test("the app's pack brings a surface and its queries, in any order", async () => {
    const { registry, object, read, put } = await setup();
    put("task");
    const pack = [
      object("surface", "today", counts({ tasks: "open-tasks" })),
      object("query", "open-tasks", COUNT),
    ];
    expect(installPack(registry, pack)).toBe(8);
    expect(installPack(registry, pack)).toBe(0);
    const answer = ok(read());
    expect(answer).toEqual({
      status: "surface",
      id: "today",
      version: "1.0.0",
      body: counts({ tasks: "open-tasks" }),
      results: {
        tasks: {
          data: { count: 1 },
          data_class: "pseudonymizable",
          as_of: new Date(NOW).toISOString(),
        },
      },
    });
    // It fits the contract.
    const frame = { jsonrpc: "2.0", id: 1, result: answer };
    expect(validate("local-response", frame).ok).toBe(true);
  });

  const button = { component: "Button", id: "tasks", label: "Go", command: "accept-plan" };
  test.each<[string, unknown, string]>([
    ["an unknown query", counts({ tasks: "other" }), "surface.unknown_query"],
    [
      "an unknown field",
      { ...counts({ tasks: "open" }), queries: { tasks: { query: "rows-only" } } },
      "surface.unknown_field",
    ],
    [
      "a command",
      { ...counts({}), root: "tasks", components: [button] },
      "surface.unknown_command",
    ],
    [
      "arguments for a query",
      counts({ tasks: "open" }, { queries: { tasks: { query: "open", args: { limit: 1 } } } }),
      "surface.query_args",
    ],
    ["code", counts({ tasks: "open" }, { script: "alert(1)" }), "surface.unrecognized_keys"],
  ])("a surface with %s is refused", async (_, body, code) => {
    const { registry, object, read } = await setup();
    installPack(registry, [object("query", "open", COUNT), object("query", "rows-only", OPEN)]);
    const ref = registry.submit(object("surface", "today", body), "vendor");
    expect(codeOf(() => registry.changeState(ref, "validated", "system"))).toBe(code);
    expect(read()).toBe("not_found");
  });

  test("C-15 a query with SQL is refused", async () => {
    const { registry, object } = await setup();
    const body = { ...COUNT, sql: "DELETE FROM entity" };
    const ref = registry.submit(object("query", "open", body), "vendor");
    expect(codeOf(() => registry.changeState(ref, "validated", "system"))).toBe(
      "query.invalid_body",
    );
  });

  test.each<RegistryAuthor>(["user", "pack-architect"])(
    "C-22 a query and a surface of the author %s are refused",
    async (author) => {
      const { registry, object } = await setup();
      installPack(registry, [object("query", "open", COUNT)]);
      for (const [kind, body] of [
        ["query", COUNT],
        ["surface", counts({ tasks: "open" })],
      ] as const) {
        const ref = registry.submit(object(kind, "mine", body, { author, pack: "" }), author);
        expect(codeOf(() => registry.changeState(ref, "validated", "user"))).toBe(
          `${kind}.not_ours`,
        );
      }
    },
  );

  test("C-22 a query and a surface in another pack are refused, also with the author vendor", async () => {
    const { registry, object } = await setup();
    installPack(registry, [object("query", "open", COUNT)]);
    for (const [kind, body] of [
      ["query", COUNT],
      ["surface", counts({ tasks: "open" })],
    ] as const) {
      const ref = registry.submit(object(kind, "mine", body, { pack: "other" }), "vendor");
      const code = codeOf(() => registry.changeState(ref, "validated", "system"));
      expect(code).toBe(`${kind}.not_ours`);
    }
  });

  test("a surface whose query is changed or gone is not read", async () => {
    const { registry, object, read } = await setup();
    const surface = object("surface", "today", counts({ tasks: "open" }));
    installPack(registry, [object("query", "open", COUNT), surface]);
    ok(read());
    // Without `count`.
    const ref = registry.submit(object("query", "open", OPEN, { version: "1.1.0" }), "vendor");
    for (const to of ["validated", "shadow", "active"] as const) {
      registry.changeState(ref, to, "system");
    }
    expect(codeOf(read)).toBe("registry.invalid_object");
    registry.changeState(ref, "deprecated", "system");
    expect(codeOf(read)).toBe("registry.invalid_object");
    installPack(registry, [object("query", "open", COUNT), surface]);
    ok(read());
  });
});

describe("what a query gives", () => {
  test("rows have the named fields that a record has, in order, and totals count those above the limit", async () => {
    const { put, run } = await setup();
    const task = (title: string, effort_minutes?: number) => put("task", { title, effort_minutes });
    for (const [title, minutes] of [["c", 30], ["a", 15], ["b"]] as const) task(title, minutes);
    const query: Query = {
      type: "task",
      rows: { fields: ["title", "effort_minutes"], order_by: { field: "title" }, limit: 2 },
      totals: { count: { op: "count" }, minutes: { op: "sum", field: "effort_minutes" } },
    };
    expect(run(query).data).toEqual({
      rows: [{ title: "a", effort_minutes: 15 }, { title: "b" }],
      count: 3,
      minutes: 45,
    });
  });

  test("at most 500 rows", async () => {
    const { put, run, registry, object } = await setup();
    for (let i = 0; i < 501; i++) put("task");
    const { data } = run({ ...OPEN, totals: { count: { op: "count" } } });
    expect(data.rows).toHaveLength(500);
    expect(data.count).toBe(501);
    const more = { type: "task", rows: { fields: ["title"], limit: 501 } };
    const ref = registry.submit(object("query", "more", more), "vendor");
    expect(codeOf(() => registry.changeState(ref, "validated", "system"))).toBe(
      "query.invalid_body",
    );
  });

  test("C-04 the class is the strictest of all that the result depends on, also of what it leaves out", async () => {
    const { put, run } = await setup();
    const done: Query = {
      type: "task",
      where: [{ field: "title", op: "eq", value: "nothing has this title" }],
      totals: { count: { op: "count" } },
    };
    expect(run(COUNT).dataClass).toBe("shareable");
    // The class of the field, before there is a record.
    const byField = run(done).dataClass;
    expect(byField).not.toBe("shareable");
    put("task", {}, "shareable");
    expect(run(COUNT).dataClass).toBe("shareable");
    expect(run(OPEN).dataClass).toBe(byField);
    put("task", {}, "local_only");
    expect(run(COUNT).dataClass).toBe("local_only");
    // It says that no record has the title, which is about the private one too.
    expect(run(done)).toEqual({ data: { count: 0 }, dataClass: "local_only" });
  });

  test("C-15 C-21 no name and no value of a query becomes SQL", async () => {
    const { store, put, run } = await setup();
    for (const type of QUERY_FIELDS.keys()) put(type, {}, "local_only");
    const seen: { sql: string; values: unknown[] }[] = [];
    const spy = new Proxy(store, {
      get: (target, key) => {
        const own = Reflect.get(target, key, target);
        if (typeof own !== "function") return own;
        return (sql: string, ...values: unknown[]) => {
          seen.push({ sql, values });
          return own.call(target, sql, ...values);
        };
      },
    }) as Store;
    const records = new Records(spy);
    const hostile = ["' OR 1=1 --", '"; DROP TABLE entity; --', "?1", "%", "\u0000", "todo"];
    const before = store.all("SELECT * FROM entity");
    const pick = <T>(items: readonly T[]) => items[rng.int(0, items.length - 1)] as T;
    let valid = 0;
    for (let i = 0; i < 10_000; i++) {
      const type = pick([...QUERY_FIELDS.keys()]);
      const names = [...(QUERY_FIELDS.get(type)?.keys() ?? []), ...hostile];
      const query = {
        type: rng.int(0, 19) === 0 ? pick(hostile) : type,
        where: [
          {
            field: pick(names),
            op: pick(["eq", "ne", "lt", "gt", "contains"]),
            value: pick([...hostile, 1, true, { today: rng.int(-366, 366) }]),
          },
        ],
        rows: { fields: [pick(names)], order_by: { field: pick(names) }, limit: 500 },
        totals: { [pick(["count", "constructor"])]: { op: "count" } },
      };
      const checked = validate("query", query);
      if (!checked.ok) continue;
      valid++;
      records.run(checked.value as Query, NOW);
    }
    expect(valid).toBeGreaterThan(50);
    // One fixed text, with the type as its only value.
    expect(new Set(seen.map(({ sql }) => sql)).size).toBe(1);
    expect(seen.every(({ values }) => values.length === 1)).toBe(true);
    expect(seen.every(({ values }) => QUERY_FIELDS.has(String(values[0])))).toBe(true);
    expect(store.all("SELECT * FROM entity")).toEqual(before);
    expect(run(COUNT).data).toEqual({ count: 1 });
  });

  test("a sum that is no number is left out", async () => {
    const { put, run } = await setup();
    const numeric = [...QUERY_FIELDS].flatMap(([type, fields]) =>
      [...fields].flatMap(([name, kind]) => (kind === "number" ? [[type, name] as const] : [])),
    );
    const found = numeric.find(([type, name]) => {
      try {
        for (let i = 0; i < 2; i++) put(type, { [name]: Number.MAX_VALUE }, "local_only");
        return true;
      } catch {
        return false; // The spec limits this one.
      }
    });
    const [type, field] = found ?? [];
    const query = { type, totals: { all: { op: "sum", field }, count: { op: "count" } } } as Query;
    expect(run(query).data).toEqual({ count: 2 });
  });
});

describe("today", () => {
  const TODAY = readFixtureJson("query/v0/valid/shifts-today.json") as Query;
  const shift = (start: string, end: string) => ({ title: "Shift", kind: "shift", start, end });

  test("a night shift is found on both of its days, and one that ends at midnight only on the first", async () => {
    const { put, run } = await setup();
    put("calendar_event", shift("2026-03-10T22:00:00+01:00", "2026-03-11T06:00:00+01:00"));
    put("calendar_event", shift("2026-03-10T16:00:00+01:00", "2026-03-11T00:00:00+01:00"));
    const on = (at: string) => (run(TODAY, Date.parse(at)).data.rows as unknown[]).length;
    expect(on("2026-03-09T23:59:59.999+01:00")).toBe(0);
    expect(on("2026-03-10T00:00:00+01:00")).toBe(2);
    expect(on("2026-03-10T23:59:59.999+01:00")).toBe(2);
    expect(on("2026-03-11T00:00:00+01:00")).toBe(1);
    expect(on("2026-03-12T00:00:00+01:00")).toBe(0);
  });

  // [zone, now, start of today, start of tomorrow]. Past days: a government can still change the rules for later ones.
  test.each([
    // 23 hours.
    ["Europe/Berlin", "2023-03-26T12:00:00+02:00", "2023-03-25T23:00Z", "2023-03-26T22:00Z"],
    // 25 hours.
    ["Europe/Berlin", "2023-10-29T00:30:00+02:00", "2023-10-28T22:00Z", "2023-10-29T23:00Z"],
    ["Asia/Colombo", "2023-06-01T20:00:00Z", "2023-06-01T18:30Z", "2023-06-02T18:30Z"],
    // The clock goes from 00:00 to 01:00, so the day begins at 01:00.
    ["America/Santiago", "2023-09-03T12:00:00Z", "2023-09-03T04:00Z", "2023-09-04T03:00Z"],
    // From 01:00 back to 00:00: midnight comes twice, and the day begins at the first.
    ["America/Havana", "2023-11-05T12:00:00Z", "2023-11-05T04:00Z", "2023-11-06T05:00Z"],
  ])("in %s at %s it begins and ends by the clock of the machine", (tz, now, today, tomorrow) => {
    process.env.TZ = tz;
    try {
      const at = Date.parse(now);
      expect(startOfDay(at, 0).toISOString()).toBe(new Date(today).toISOString());
      expect(startOfDay(at, 1).toISOString()).toBe(new Date(tomorrow).toISOString());
    } finally {
      process.env.TZ = "Europe/Berlin";
    }
  });
});

describe("reading a surface", () => {
  test("ADR-0010 writes nothing", async () => {
    const { store, registry, object, put, read } = await setup();
    put("task");
    installPack(registry, [
      object("query", "open", COUNT),
      object("surface", "today", counts({ tasks: "open" })),
    ]);
    const changes = () => store.get("SELECT total_changes() AS n")?.n;
    const before = changes();
    ok(read());
    expect(read("other")).toBe("not_found");
    expect(changes()).toBe(before);
  });

  test("results that do not fit into one message are too large, and nothing is cut", async () => {
    const { registry, object, put, read } = await setup();
    const names = Array.from({ length: 32 }, (_, n) => `q${n}`);
    const both: Query = { ...COUNT, rows: { fields: ["title"], limit: 500 } };
    installPack(registry, [
      object("query", "open", both),
      object("surface", "today", counts(Object.fromEntries(names.map((n) => [n, "open"])))),
    ]);
    const title = "t".repeat(150);
    for (let i = 0; i < 380; i++) put("task", { title });
    const answer = ok(read());
    expect(Object.keys(answer.results).sort()).toEqual(names.sort());
    const bytes = Buffer.byteLength(JSON.stringify(answer));
    expect(bytes).toBeGreaterThan(1.8 * 1024 * 1024);
    expect(bytes).toBeLessThanOrEqual(2 * 1024 * 1024);
    for (let i = 0; i < 120; i++) put("task", { title });
    expect(read()).toBe("too_large");
  });
});
