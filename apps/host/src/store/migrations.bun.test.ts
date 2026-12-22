import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { redact } from "@hn/log";
import { openStore, type Store } from "./index";
import { MIGRATIONS, type Migration } from "./migrations";

const dirs: string[] = [];
const stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tempPath(): string {
  const dir = mkdtempSync(join(tmpdir(), "hn-migrate-"));
  dirs.push(dir);
  return join(dir, "node.db");
}
async function open(path: string, migrations: readonly Migration[]): Promise<Store> {
  const platform = { databaseKey: async () => redact(new Uint8Array(32).fill(7)) };
  const store = await openStore({ path, platform, migrations });
  stores.push(store);
  return store;
}
const migration = (version: number, ...statements: string[]): Migration => ({
  version,
  name: `step-${version}`,
  statements,
});
const ONE = migration(1, "CREATE TABLE a (id INTEGER PRIMARY KEY, v TEXT)");
const TWO = migration(2, "CREATE TABLE b (id INTEGER PRIMARY KEY)");
const has = (s: Store, name: string) =>
  s.get("SELECT 1 AS x FROM sqlite_schema WHERE name = ?", name) !== undefined;
const applied = (s: Store) => s.all("SELECT version, name FROM schema_migration ORDER BY version");

/** A database at version 1 holding one row. */
async function atVersionOne(): Promise<string> {
  const path = tempPath();
  const store = await open(path, [ONE]);
  store.run("INSERT INTO a (v) VALUES (?)", "kept");
  store.close();
  return path;
}
async function expectUntouched(path: string): Promise<void> {
  const store = await open(path, [ONE]);
  expect(has(store, "marker")).toBe(false);
  expect(store.all("SELECT v FROM a")).toEqual([{ v: "kept" }]);
  expect(applied(store)).toEqual([{ version: 1, name: "step-1" }]);
}

describe("migrations", () => {
  test("the shipped list is numbered 1, 2, 3, ...", () => {
    expect(MIGRATIONS.map((m) => m.version)).toEqual(MIGRATIONS.map((_, i) => i + 1));
  });

  test("C-17 migrates from empty with every allowed statement and records each version", async () => {
    const all = [
      ONE,
      migration(
        2,
        "create table b (id INTEGER PRIMARY KEY)",
        "CREATE VIRTUAL TABLE f USING fts5(body)",
        "CREATE VIRTUAL TABLE e USING vec0(embedding float[4])",
        "CREATE INDEX a_v ON a (v)",
        "CREATE UNIQUE INDEX a_id_v ON a (id, v)",
        "ALTER TABLE a ADD COLUMN extra TEXT",
        "ALTER TABLE a ADD more INTEGER",
      ),
    ];
    const store = await open(tempPath(), all);
    for (const name of ["a", "b", "f", "e", "a_v", "a_id_v"]) expect(has(store, name)).toBe(true);
    store.run("INSERT INTO a (v, extra, more) VALUES (?, ?, ?)", "v", "x", 1);
    expect(applied(store)).toEqual([
      { version: 1, name: "step-1" },
      { version: 2, name: "step-2" },
    ]);
    for (const row of store.all("SELECT sha256 FROM schema_migration")) {
      expect(row.sha256).toBeTruthy();
    }
  });

  test("reopening applies only the new migrations and keeps data", async () => {
    const path = await atVersionOne();
    // Re-running ONE would fail because table a exists.
    (await open(path, [ONE, TWO])).close();
    const store = await open(path, [ONE, TWO]);
    expect(has(store, "b")).toBe(true);
    expect(store.all("SELECT v FROM a")).toEqual([{ v: "kept" }]);
    expect(applied(store).map((r) => r.version)).toEqual([1, 2]);
  });

  test("a failing statement rolls back every pending migration", async () => {
    const path = await atVersionOne();
    const bad = [ONE, migration(2, "CREATE TABLE marker (x)"), migration(3, "CREATE TABLE a (x)")];
    await expect(open(path, bad)).rejects.toMatchObject({ code: "store.query_failed" });
    await expectUntouched(path);
  });

  test.each<[string, string]>([
    ["DROP TABLE", "DROP TABLE a"],
    ["DROP INDEX", "DROP INDEX IF EXISTS i"],
    ["DELETE", "DELETE FROM a"],
    ["UPDATE", "UPDATE a SET v = NULL"],
    ["INSERT", "INSERT INTO a (v) VALUES ('x')"],
    ["RENAME TO", "ALTER TABLE a RENAME TO z"],
    ["RENAME COLUMN", "ALTER TABLE a RENAME COLUMN v TO w"],
    ["RENAME without COLUMN", "ALTER TABLE a RENAME v TO w"],
    ["DROP COLUMN", "ALTER TABLE a DROP COLUMN v"],
    ["DROP without COLUMN", "ALTER TABLE a DROP v"],
    ["CREATE TRIGGER", "CREATE TRIGGER g AFTER INSERT ON a BEGIN DELETE FROM a; END"],
    ["CREATE VIEW", "CREATE VIEW w AS SELECT v FROM a"],
    ["PRAGMA", "PRAGMA foreign_keys = OFF"],
    ["a line comment hiding a DROP", "-- CREATE TABLE c (x)\nDROP TABLE a"],
    ["a block comment hiding a DROP", "/* CREATE TABLE c (x) */ DROP TABLE a"],
    // Comments count as white space to SQLite: these two once passed the filter.
    ["a DROP COLUMN spaced with comments", "ALTER TABLE a/**/DROP/**/COLUMN/**/v/* add x*/"],
    ["a RENAME spaced with comments", "ALTER TABLE a/**/RENAME/**/TO/**/z/* add x*/"],
    ["a DROP COLUMN behind an odd table name", 'ALTER TABLE "a add x" DROP COLUMN v'],
    ["ADD CONSTRAINT", "ALTER TABLE a ADD CONSTRAINT c CHECK (v <> '')"],
    ["ADD CHECK", "ALTER TABLE a ADD CHECK (v <> '')"],
    ["two statements in one string", "CREATE TABLE c (x); DROP TABLE a"],
    ["two allowed statements in one string", "CREATE TABLE c (x); CREATE TABLE d (x)"],
  ])("C-17 refuses %s and applies nothing", async (_name, statement) => {
    const path = await atVersionOne();
    const bad = [ONE, migration(2, "CREATE TABLE marker (x)", statement)];
    await expect(open(path, bad)).rejects.toMatchObject({ code: "store.invalid_migration" });
    await expectUntouched(path);
  });

  test.each([[[2]], [[0]], [[1, 3]], [[2, 1]], [[1, 1]], [[1, 1.5]]])(
    "versions %p are refused and nothing is applied",
    async (versions) => {
      const path = tempPath();
      const bad = versions.map((v, i) => migration(v, `CREATE TABLE t${i} (x)`));
      await expect(open(path, bad)).rejects.toMatchObject({ code: "store.invalid_migration" });
      const store = await open(path, []);
      expect(has(store, "t0")).toBe(false);
    },
  );

  test("C-17 a migration edited after it was applied is refused", async () => {
    const path = await atVersionOne();
    const edited = migration(1, "CREATE TABLE a (id INTEGER PRIMARY KEY, v BLOB)");
    await expect(
      open(path, [edited, migration(2, "CREATE TABLE marker (x)")]),
    ).rejects.toMatchObject({ code: "store.migration_changed" });
    await expectUntouched(path);
  });

  test.each<[string, readonly Migration[]]>([
    ["one version behind", [ONE]],
    ["with no migrations", []],
  ])("a newer database is refused by a build %s", async (_name, known) => {
    const path = tempPath();
    (await open(path, [ONE, TWO])).close();
    await expect(open(path, known)).rejects.toMatchObject({ code: "store.schema_newer" });
  });
});
