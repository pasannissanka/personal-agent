import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { redact } from "@hn/log";
import type { PlatformPort } from "../platform";
import { openStore, type SqlValue, type Store, StoreError } from "./index";
import { selfTest } from "./self-test";

// Built at run time, so it cannot show up in an error just because a source line is quoted.
const CANARY = `zzcanary${"q".repeat(8)}`;
const dirs: string[] = [];
const stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  // Fails on Windows if a failed open left its handle behind.
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tempPath(): string {
  const dir = mkdtempSync(join(tmpdir(), "hn-store-"));
  dirs.push(dir);
  return join(dir, "node.db");
}
const platform = (fill = 7, length = 32): PlatformPort => ({
  databaseKey: async () => redact(new Uint8Array(length).fill(fill)),
});
async function open(path = tempPath(), port = platform()): Promise<Store> {
  const store = await openStore({ path, platform: port });
  stores.push(store);
  return store;
}
async function withTable(path?: string): Promise<Store> {
  const store = await open(path);
  store.run("CREATE TABLE t (v)");
  return store;
}
const count = (s: Store) => s.get("SELECT count(*) AS n FROM t")?.n;
function thrown(fn: () => unknown): StoreError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(StoreError);
    return error as StoreError;
  }
  throw new Error("expected a StoreError");
}

describe("open and encryption", () => {
  test("the database and its WAL are encrypted and the right key reads them back", async () => {
    const path = tempPath();
    const store = await withTable(path);
    store.run("INSERT INTO t VALUES (?)", CANARY);
    expect(statSync(`${path}-wal`).size).toBeGreaterThan(0);
    for (const file of [path, `${path}-wal`]) {
      const bytes = readFileSync(file);
      expect(bytes.includes("SQLite format 3")).toBe(false);
      expect(bytes.includes(CANARY)).toBe(false);
    }
    store.close();
    expect(readFileSync(path).includes(CANARY)).toBe(false);
    expect((await open(path)).all("SELECT v FROM t")).toEqual([{ v: CANARY }]);
  });

  test("open sets WAL, full syncing and foreign keys", async () => {
    const store = await open();
    expect(store.get("PRAGMA journal_mode")).toEqual({ journal_mode: "wal" });
    expect(store.get("PRAGMA synchronous")).toEqual({ synchronous: 2 });
    expect(store.get("PRAGMA fullfsync")).toEqual({ fullfsync: 1 });
    expect(store.get("PRAGMA foreign_keys")).toEqual({ foreign_keys: 1 });
  });

  test.each<[string, (path: string) => Promise<void> | void, number]>([
    ["a wrong key", async (p) => (await withTable(p)).close(), 8],
    [
      "a plaintext SQLite file",
      (p) => {
        const db = new Database(p);
        db.run("CREATE TABLE t (v)");
        db.close();
      },
      7,
    ],
    ["a garbage file", (p) => writeFileSync(p, new Uint8Array(8192).fill(0xa5)), 7],
  ])("C-01 %s is rejected and left unchanged", async (_name, prepare, fill) => {
    const path = tempPath();
    await prepare(path);
    const before = readFileSync(path);
    await expect(open(path, platform(fill))).rejects.toMatchObject({ code: "store.key_rejected" });
    expect(readFileSync(path).equals(before)).toBe(true);
  });

  test.each([0, 16, 31, 33])("a %i byte key is invalid and creates no file", async (length) => {
    const path = tempPath();
    await expect(open(path, platform(7, length))).rejects.toMatchObject({
      code: "store.invalid_key",
    });
    expect(existsSync(path)).toBe(false);
  });

  test("C-01 an emptied file with a WAL beside it is refused, not started afresh", async () => {
    const from = tempPath();
    const path = tempPath();
    (await withTable(from)).run("INSERT INTO t VALUES (1)");
    copyFileSync(`${from}-wal`, `${path}-wal`);
    writeFileSync(path, "");
    await expect(open(path)).rejects.toMatchObject({ code: "store.database_damaged" });
    expect(statSync(`${path}-wal`).size).toBeGreaterThan(0);
  });

  test.each([
    "ATTACH 'plain.db' AS p KEY ''",
    "/* x */ ATTACH ':memory:' AS p",
    "PRAGMA rekey = ''",
    "PRAGMA main.ReKey = ''",
    "PRAGMA key = 'x'",
    "PRAGMA hexrekey = ''",
    "VACUUM INTO 'plain.db'",
  ])("C-01 no statement can leave encryption: %s", async (sql) => {
    const path = tempPath();
    const store = await withTable(path);
    expect(thrown(() => store.run(sql)).code).toBe("store.query_failed");
    store.run("VACUUM");
    store.close();
    expect(readFileSync(path).includes("SQLite format 3")).toBe(false);
    expect(existsSync("plain.db")).toBe(false);
  });

  test("a platform rejection propagates and creates no file", async () => {
    const path = tempPath();
    const failure = new Error("keychain unavailable");
    const port: PlatformPort = { databaseKey: () => Promise.reject(failure) };
    await expect(open(path, port)).rejects.toBe(failure);
    expect(existsSync(path)).toBe(false);
  });

  test.skipIf(process.platform === "win32")("the database files have mode 0600", async () => {
    const path = tempPath();
    (await withTable(path)).close();
    chmodSync(path, 0o644);
    (await open(path)).run("INSERT INTO t VALUES (1)");
    for (const file of [path, `${path}-wal`]) expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  test("selfTest resolves (FTS5, sqlite-vec, wrong key refused)", async () => {
    await expect(selfTest()).resolves.toBeUndefined();
  });
});

describe("binding and statements", () => {
  test.each<[string, SqlValue, string]>([
    ["null", null, "null"],
    ["0", 0, "integer"],
    ["-1", -1, "integer"],
    ["1.5", 1.5, "real"],
    ["2^53-1", Number.MAX_SAFE_INTEGER, "integer"],
    ["a bigint above 2^53", 2n ** 53n + 1n, "integer"],
    ["a bigint below -2^53", -(2n ** 53n) - 1n, "integer"],
    ["empty text", "", "text"],
    ["unicode text", "ආයුබෝවන් — 東京 🚀", "text"],
    ["text with NUL", "a\u0000b", "text"],
    ["an empty blob", new Uint8Array(0), "blob"],
    ["a blob", new Uint8Array([0, 1, 255, 0]), "blob"],
  ])("round trips %s", async (_name, value, type) => {
    const store = await withTable();
    store.run("INSERT INTO t VALUES (?)", value);
    const row = store.get("SELECT v, typeof(v) AS type FROM t");
    expect(row?.type).toBe(type);
    if (value instanceof Uint8Array) {
      expect(row?.v).toBeInstanceOf(Uint8Array);
      expect(Array.from(row?.v as Uint8Array)).toEqual(Array.from(value));
    } else expect(row?.v).toBe(value);
  });

  test("a safe bigint comes back as a number; get of no rows is undefined", async () => {
    const store = await withTable();
    expect(store.get("SELECT v FROM t")).toBeUndefined();
    store.run("INSERT INTO t VALUES (?)", 5n);
    expect(store.all("SELECT v FROM t")).toEqual([{ v: 5 }]);
  });

  test("parameters are data, not SQL", async () => {
    const store = await withTable();
    const hostile = "'); DROP TABLE t; --";
    store.run("INSERT INTO t VALUES (?)", hostile);
    expect(store.all("SELECT v FROM t WHERE v = ?", hostile)).toEqual([{ v: hostile }]);
  });

  test.each<[string, string, SqlValue[]]>([
    ["a second statement", "INSERT INTO t VALUES (1); INSERT INTO t VALUES (2)", []],
    ["text after the statement", "INSERT INTO t VALUES (1); nonsense", []],
    ["too few parameters", "INSERT INTO t VALUES (?)", []],
    ["too many parameters", "INSERT INTO t VALUES (?)", [1, 2]],
    ["NaN", "INSERT INTO t VALUES (?)", [Number.NaN]],
    ["Infinity", "INSERT INTO t VALUES (?)", [Number.POSITIVE_INFINITY]],
    ["-Infinity", "INSERT INTO t VALUES (?)", [Number.NEGATIVE_INFINITY]],
  ])("%s fails and runs nothing", async (_name, sql, params) => {
    const store = await withTable();
    for (const method of ["run", "all", "get"] as const) {
      expect(thrown(() => store[method](sql, ...params)).code).toBe("store.query_failed");
    }
    expect(count(store)).toBe(0);
  });

  test("load_extension() is unavailable", async () => {
    const store = await open();
    const error = thrown(() => store.get("SELECT load_extension(?)", "missing"));
    expect(error.code).toBe("store.query_failed");
  });

  test.each<[string, string]>([
    ["a UNIQUE violation", "INSERT INTO u VALUES (?)"],
    ["a malformed FTS5 MATCH", "SELECT * FROM f WHERE f MATCH ?"],
  ])("C-21 the error for %s has no bound value", async (name, sql) => {
    const store = await open();
    store.run("CREATE TABLE u (v TEXT UNIQUE)");
    store.run("CREATE VIRTUAL TABLE f USING fts5(body)");
    store.run("INSERT INTO u VALUES (?)", CANARY);
    // As a MATCH string this is a column filter, and SQLite's own message would quote the column.
    const value = name.includes("MATCH") ? `${CANARY} : x` : CANARY;
    const error = thrown(() => store.all(sql, value));
    expect(error.code).toBe("store.query_failed");
    expect(typeof error.sqliteCode).toBe("number");
    const text = [error.message, error.stack, JSON.stringify(error), String(error.cause)];
    expect(text.join("\n")).not.toContain(CANARY);
  });
});

describe("transaction and close", () => {
  test("commits and returns the callback's value", async () => {
    const store = await withTable();
    const result = store.transaction(() => {
      store.run("INSERT INTO t VALUES (1)");
      return "done";
    });
    expect(result).toBe("done");
    expect(count(store)).toBe(1);
  });

  test("rolls back and rethrows, and the store stays usable", async () => {
    const store = await withTable();
    const failure = new Error("boom");
    expect(() =>
      store.transaction(() => {
        store.run("INSERT INTO t VALUES (1)");
        throw failure;
      }),
    ).toThrow(failure);
    expect(count(store)).toBe(0);
    store.transaction(() => store.run("INSERT INTO t VALUES (2)"));
    expect(count(store)).toBe(1);
  });

  test("close is idempotent and later calls throw store.closed", async () => {
    const store = await open();
    store.close();
    store.close();
    let called = false;
    const calls = [
      () => store.run("SELECT 1"),
      () => store.all("SELECT 1"),
      () => store.get("SELECT 1"),
      () =>
        store.transaction(() => {
          called = true;
        }),
    ];
    for (const call of calls) expect(thrown(call).code).toBe("store.closed");
    expect(called).toBe(false);
  });
});
