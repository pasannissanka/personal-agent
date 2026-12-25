import { describe, expect, it } from "vitest";
import { createLogger, type LogCode, type LogFields, type Logger, redact } from "./index";

const SECRET = "canary-secret-7f3a9c"; // gitleaks:allow (made-up test value)
const CONTENT = "Canary user content: lunch at noon, write to persona@example.test";
const ULID = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
const EPOCH = "1970-01-01T00:00:00.000Z";
const FIELDS = [
  "run_id",
  "session_id",
  "parent_run_id",
  "schedule_id",
  "error_code",
  "data_class",
  "duration_ms",
  "count",
];

function setup(level?: "debug" | "info" | "warn" | "error") {
  const lines: string[] = [];
  const sink = (line: string) => void lines.push(line);
  const log = createLogger({ sink, now: () => 0, ...(level && { level }) });
  const parsed = () => lines.map((line) => JSON.parse(line) as Record<string, unknown>);
  return { log, lines, parsed };
}
const base = { time: EPOCH, level: "info", event: "test.event" };
const loose = (value: unknown) => value as LogFields;

// Puts the canary in every position a caller can reach; returns the number of lines expected.
function spray(log: Logger, canary: unknown): number {
  const text = String(canary);
  const bad = [
    ...FIELDS.map((key) => ({ [key]: canary })),
    { [CONTENT]: 1 },
    { message: canary },
    { count: { nested: canary } },
    { count: [canary] },
    { error_code: new Error(`failed: ${text}`) },
  ];
  for (const fields of bad) log.info("test.event", loose(fields));
  log.info(canary as LogCode);
  log.error(`failed: ${text}` as LogCode);
  const child = log.child(loose({ run_id: canary, [SECRET]: canary }));
  child.warn("test.event");
  child.child(loose({ note: canary })).error("test.event");
  return bad.length + 4;
}

describe("createLogger", () => {
  it("writes one JSON line with time, level, event and every accepted field", () => {
    const { log, lines, parsed } = setup();
    const ids = { run_id: ULID, session_id: ULID, parent_run_id: ULID, schedule_id: ULID };
    const fields = {
      ...ids,
      error_code: "vault.locked",
      data_class: "local_only",
      duration_ms: 1.5,
      count: 0,
    } as const;
    log.info("test.event", fields);
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain("\n");
    expect(parsed()[0]).toEqual({ ...base, ...fields });
    expect(Object.keys(parsed()[0] ?? {}).slice(0, 3)).toEqual(["time", "level", "event"]);
  });

  it("reads now() for each line", () => {
    const lines: string[] = [];
    let ms = 0;
    const log = createLogger({ sink: (line) => void lines.push(line), now: () => ms });
    log.info("test.event");
    ms = 1000;
    log.info("test.event");
    expect(lines.map((line) => JSON.parse(line).time)).toEqual([EPOCH, "1970-01-01T00:00:01.000Z"]);
  });

  it.each([
    [undefined, ["info", "warn", "error"]],
    ["debug", ["debug", "info", "warn", "error"]],
    ["warn", ["warn", "error"]],
    ["error", ["error"]],
  ] as const)("filters below minimum level %s", (level, expected) => {
    const { log, parsed } = setup(level);
    for (const method of ["debug", "info", "warn", "error"] as const) log[method]("test.event");
    expect(parsed().map((line) => line.level)).toEqual(expected);
  });

  it.each(["a.b", "area_1.reason_2.detail", `a.${"b".repeat(62)}`])("accepts event %s", (event) => {
    const { log, parsed } = setup();
    log.info(event as LogCode);
    expect(parsed()[0]?.event).toBe(event);
  });

  it.each([
    "",
    "single",
    "Area.reason",
    "area.Reason",
    "area..reason",
    "area.reason.",
    "1a.b",
    "a.b c",
    "a.b\n",
    `a.${"b".repeat(63)}`,
  ])("replaces invalid event %j", (event) => {
    const { log, parsed } = setup();
    log.info(event as LogCode, { count: 1 });
    expect(parsed()).toEqual([{ ...base, event: "log.invalid_event", count: 1 }]);
  });

  it.each([
    ["run_id", ULID.toLowerCase()],
    ["session_id", `8${ULID.slice(1)}`],
    ["parent_run_id", ULID.slice(1)],
    ["run_id", Object(ULID)],
    ["schedule_id", ULID.toLowerCase()],
    ["error_code", "locked"],
    ["error_code", `a.${"b".repeat(63)}`],
    ["data_class", "public"],
    ["duration_ms", -1],
    ["duration_ms", Number.NaN],
    ["duration_ms", Number.POSITIVE_INFINITY],
    ["duration_ms", "5"],
    ["count", 1.5],
    ["count", -1],
    ["count", null],
    ["time", "2000-01-01T00:00:00.000Z"],
    ["level", "error"],
    ["event", "other.event"],
    ["dropped", 0],
  ])("drops %s = %s and counts it", (key, value) => {
    const { log, parsed } = setup();
    log.info("test.event", loose({ [key]: value }));
    expect(parsed()).toEqual([{ ...base, dropped: 1 }]);
  });

  it("counts several drops, keeps good fields and ignores undefined", () => {
    const { log, parsed } = setup();
    log.info("test.event", loose({ count: 2, extra: 1, duration_ms: -1 }));
    log.info("test.event", loose({ count: undefined, extra: undefined }));
    expect(parsed()).toEqual([{ ...base, count: 2, dropped: 2 }, base]);
  });

  it("merges child context, lets call fields win and leaves the parent unchanged", () => {
    const { log, parsed } = setup();
    const child = log.child({ run_id: ULID, count: 1 });
    child.child({ duration_ms: 3 }).info("test.event", { count: 2 });
    log.info("test.event");
    expect(parsed()).toEqual([{ ...base, run_id: ULID, count: 2, duration_ms: 3 }, base]);
  });

  it("counts bad child context on every line it affects", () => {
    const { log, parsed } = setup();
    const child = log.child(loose({ extra: 1 }));
    child.info("test.event");
    child.info("test.event", loose({ other: 1 }));
    expect(parsed().map((line) => line.dropped)).toEqual([1, 2]);
  });

  it("keeps a good child value when the call passes a bad one", () => {
    const { log, parsed } = setup();
    log.child({ count: 1 }).info("test.event", { count: -1 });
    expect(parsed()).toEqual([{ ...base, count: 1, dropped: 1 }]);
  });

  it("reads each field once, so a changing getter cannot slip past the check", () => {
    const { log, lines } = setup();
    let reads = 0;
    const shifty = {
      get run_id() {
        return reads++ === 0 ? ULID : CONTENT;
      },
    };
    log.info("test.event", shifty);
    expect(lines.join()).not.toContain("Canary");
  });

  it("does not throw on hostile input", () => {
    const { log, lines } = setup();
    const getter = {
      get count(): number {
        throw new Error(CONTENT);
      },
    };
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    const proxy = new Proxy(
      {},
      {
        ownKeys() {
          throw new Error(CONTENT);
        },
      },
    );
    for (const fields of [getter, cycle, proxy, null, CONTENT, { count: 1n }]) {
      expect(() => log.info("test.event", loose(fields))).not.toThrow();
      expect(() => log.child(loose(fields)).info("test.event")).not.toThrow();
    }
    expect(() => log.info(Symbol(CONTENT) as unknown as LogCode)).not.toThrow();
    expect(lines.join()).not.toContain("Canary");
  });

  it("rejects unknown and mistyped fields at compile time", () => {
    const { log, parsed } = setup();
    // @ts-expect-error unknown field
    log.info("test.event", { message: "x" });
    // @ts-expect-error duration_ms is a number
    log.info("test.event", { duration_ms: "5" });
    // @ts-expect-error Redacted is not a field value
    log.info("test.event", { error_code: redact(SECRET) });
    expect(parsed().map((line) => line.dropped)).toEqual([1, 1, 1]);
    const text: string = CONTENT;
    // @ts-expect-error a plain string is not an event
    log.info(text);
    // @ts-expect-error a plain string is not an error code
    log.info("test.event", { error_code: text });
  });

  it("C-21 logger redacts Redacted values", () => {
    const { log, lines } = setup();
    const secret = redact(SECRET);
    const count =
      spray(log, secret) + spray(log, redact({ token: SECRET })) + spray(log, `token ${secret}`);
    expect(lines).toHaveLength(count);
    expect(lines.join("\n")).not.toContain(SECRET);
  });

  it("C-26 log canary never appears in output", () => {
    const { log, lines } = setup("debug");
    const count = spray(log, CONTENT);
    expect(lines).toHaveLength(count);
    expect(lines.join("\n").toLowerCase()).not.toContain("canary");
    expect(lines.join("\n")).not.toContain("example.test");
  });
});
