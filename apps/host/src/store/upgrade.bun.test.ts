import { afterEach, describe, expect, test } from "bun:test";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runProgram } from "@hn/testkit";
import { NEW, OLD, platform } from "./__fixtures__/upgrade";
import { openStore, type Store, type UpgradeStep } from "./index";
import { MIGRATIONS, type Migration, migrate } from "./migrations";
import { connector } from "./open";

const CHILD = join(import.meta.dir, "__fixtures__", "upgrade.ts");
const HOSTD: string = JSON.parse(
  readFileSync(join(import.meta.dir, "../../package.json"), "utf8"),
).version;
const UPDATE: UpgradeStep[] = ["copied", "snapshot", "migrated", "tested", "good", "removed"];
const RESTORE: UpgradeStep[] = ["restoring", "cleared", "restored"];
const CANARY = `zzcanary${"q".repeat(8)}`;
const ROWS = Array.from({ length: 500 }, (_, i) => ({ id: i + 1, v: `${CANARY}-${i}` }));

const dirs: string[] = [];
const stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tempPath(): string {
  const dir = mkdtempSync(join(tmpdir(), "hn-upgrade-"));
  dirs.push(dir);
  return join(dir, "node.db");
}
async function open(path: string, migrations = NEW, onStep?: (step: UpgradeStep) => void) {
  const store = await openStore({ path, platform, migrations, ...(onStep && { onStep }) });
  stores.push(store);
  return store;
}
const failAt = (at: UpgradeStep) => (step: UpgradeStep) => {
  if (step === at) throw new Error("injected failure");
};
const files = (path: string) => readdirSync(dirname(path)).sort();
const goodRows = (s: Store) => s.all("SELECT version, hostd FROM schema_good ORDER BY version");

/** A closed database at the old version. `change` runs before it is closed. */
async function oldDatabase(change?: (store: Store) => void): Promise<string> {
  const path = tempPath();
  const store = await open(path, OLD);
  store.transaction(() => {
    for (const row of ROWS) store.run("INSERT INTO a VALUES (?, ?)", row.id, row.v);
  });
  change?.(store);
  store.close();
  return path;
}
/** Opens with the given version and checks that the database is wholly of that version. */
async function expectState(path: string, migrations: readonly Migration[]): Promise<Store> {
  const store = await open(path, migrations);
  const names = store.all("SELECT name FROM sqlite_schema WHERE name IN ('a_v', 'b')");
  expect(names.length).toBe(migrations === NEW ? 2 : 0);
  expect(store.all("SELECT id, v FROM a ORDER BY id")).toEqual(ROWS);
  expect(store.all("PRAGMA integrity_check")).toEqual([{ integrity_check: "ok" }]);
  return store;
}
/** The update fails, and the database is put back exactly as it was. */
async function expectRolledBack(
  path: string,
  { migrations = NEW, onStep = undefined as ((s: UpgradeStep) => void) | undefined, by = HOSTD },
): Promise<void> {
  const before = readFileSync(path);
  await expect(open(path, migrations, onStep)).rejects.toMatchObject({
    code: "store.rolled_back",
    message: expect.stringContaining(by),
  });
  expect(files(path)).toEqual(["node.db"]);
  expect(readFileSync(path).equals(before)).toBe(true);
}

/** Runs the child, and proves that it died at that step. */
async function die(path: string, at: UpgradeStep, fail = ""): Promise<void> {
  const { code, out, err } = await runProgram(process.execPath, [CHILD, path, at, fail]);
  expect({ code, last: out.trim().split("\n").at(-1), err }).toEqual({
    code: process.platform === "win32" ? 1 : null,
    last: at,
    err: "",
  });
}

describe("when there is an update", () => {
  test("only a migrated database with pending migrations is updated, step by step", async () => {
    const steps: UpgradeStep[] = [];
    const record = (step: UpgradeStep) => steps.push(step);
    const fresh = tempPath();
    (await open(tempPath(), [], record)).close();
    (await open(fresh, NEW, record)).close();
    const again = await open(fresh, NEW, record);
    expect(goodRows(again)).toEqual([{ version: 2, hostd: HOSTD }]);
    again.close();
    expect(steps).toEqual([]);
    expect(files(fresh)).toEqual(["node.db"]);

    const path = await oldDatabase();
    const store = await open(path, NEW, record);
    expect(steps).toEqual(UPDATE);
    expect(goodRows(store)).toContainEqual({ version: 2, hostd: HOSTD });
  });

  test("hostd's own migrations keep the event log append-only after an update", async () => {
    const path = tempPath();
    (await open(path, MIGRATIONS.slice(0, -1))).close();
    const steps: UpgradeStep[] = [];
    const store = await openStore({ path, platform, onStep: (step) => steps.push(step) });
    stores.push(store);
    expect(steps).toEqual(UPDATE);
    const triggers = store.all("SELECT name FROM temp.sqlite_schema WHERE type = 'trigger'");
    expect(triggers.length).toBe(3);
  });

  test.each<[string, readonly Migration[]]>([
    ["store.invalid_migration", [...OLD, { version: 2, name: "x", statements: ["DROP TABLE a"] }]],
    ["store.migration_changed", [{ version: 1, name: "old", statements: [] }, ...NEW.slice(1)]],
    ["store.schema_newer", []],
  ])("%s is found before any snapshot", async (code, migrations) => {
    const path = await oldDatabase();
    const steps: UpgradeStep[] = [];
    const record = (step: UpgradeStep) => steps.push(step);
    await expect(open(path, migrations, record)).rejects.toMatchObject({ code });
    expect(steps).toEqual([]);
    expect(files(path)).toEqual(["node.db"]);
    await open(path, NEW, record);
    expect(steps).toEqual(UPDATE);
  });
});

describe("snapshot", () => {
  test.each<[string, (path: string) => Promise<((s: UpgradeStep) => void) | undefined>]>([
    ["an error once the copy is made", async () => failAt("copied")],
    [
      "a copy that cannot be created",
      async (path) => {
        mkdirSync(`${path}.snapshot.tmp`);
        writeFileSync(join(`${path}.snapshot.tmp`, "x"), "x");
        return undefined;
      },
    ],
    [
      "another connection holding the WAL",
      async (path) => {
        const other = await open(path, OLD);
        other.run("INSERT INTO child VALUES (1)");
        other.run("BEGIN");
        other.all("SELECT * FROM child");
        expect(statSync(`${path}-wal`).size).toBeGreaterThan(0);
        return undefined;
      },
    ],
  ])(
    "%s means no migration",
    async (_name, prepare) => {
      const path = await oldDatabase();
      const onStep = await prepare(path);
      await expect(open(path, NEW, onStep)).rejects.toMatchObject({
        code: "store.snapshot_failed",
      });
      expect(existsSync(`${path}.snapshot`)).toBe(false);
      // Only what the test itself put in the way may be left.
      const blocked = _name === "a copy that cannot be created";
      expect(existsSync(`${path}.snapshot.tmp`)).toBe(blocked);
      for (const s of stores.splice(0)) s.close();
      if (blocked) rmSync(`${path}.snapshot.tmp`, { recursive: true });
      await expectState(path, OLD);
    },
    20_000,
  );

  test("C-17 C-21 the snapshot is encrypted and kept until the new version is marked good", async () => {
    const path = await oldDatabase();
    const seen: [UpgradeStep, boolean][] = [];
    await open(path, NEW, (step) => {
      seen.push([step, existsSync(`${path}.snapshot`)]);
      if (step !== "snapshot") return;
      const bytes = readFileSync(`${path}.snapshot`);
      expect(bytes.includes("SQLite format 3")).toBe(false);
      expect(bytes.includes(CANARY)).toBe(false);
      if (process.platform !== "win32") {
        expect(statSync(`${path}.snapshot`).mode & 0o777).toBe(0o600);
      }
    });
    expect(seen).toEqual(UPDATE.map((s) => [s, !["copied", "removed"].includes(s)]));
    expect(existsSync(`${path}.snapshot`)).toBe(false);
  });

  test("C-17 a leftover snapshot of a version marked good is removed, newer data kept", async () => {
    const path = await oldDatabase();
    const old = tempPath();
    copyFileSync(path, old);
    const store = await open(path);
    store.run("INSERT INTO b VALUES (1)");
    store.close();
    copyFileSync(old, `${path}.snapshot`);
    const next = await expectState(path, NEW);
    expect(next.all("SELECT id FROM b")).toEqual([{ id: 1 }]);
    expect(existsSync(`${path}.snapshot`)).toBe(false);
  });
});

describe("roll back", () => {
  const broken: Migration[] = [
    ...OLD,
    { version: 2, name: "new", statements: ["CREATE TABLE b (x)", "CREATE TABLE a (x)"] },
  ];
  const none = () => {};
  const noMark = (s: Store) =>
    s.run(
      "CREATE TRIGGER no_mark BEFORE INSERT ON schema_good WHEN NEW.version = 2 AND NEW.hostd <> '' BEGIN SELECT RAISE(ABORT, 'no'); END",
    );
  const orphan = (s: Store) => {
    s.run("PRAGMA foreign_keys = OFF");
    s.run("INSERT INTO child VALUES (9999)");
  };
  /** Stands for the older hostd that last marked the old schema good. */
  const markedBy = (s: Store) => {
    s.run(
      "CREATE TABLE IF NOT EXISTS schema_good (version INTEGER PRIMARY KEY, hostd TEXT NOT NULL)",
    );
    s.run("INSERT OR REPLACE INTO schema_good VALUES (1, '9.9.9-test')");
  };

  test.each<[string, Parameters<typeof expectRolledBack>[1], (s: Store) => void]>([
    ["a failure after the snapshot", { onStep: failAt("snapshot") }, none],
    ["a failure after the migration", { onStep: failAt("migrated") }, none],
    ["a failure after the self-test", { onStep: failAt("tested") }, none],
    ["a failing statement", { migrations: broken }, none],
    ["a foreign key violation", {}, orphan],
    ["a mark that cannot be written", {}, noMark],
  ])("%s puts the old database back", async (_name, how, damage) => {
    const path = await oldDatabase((s) => {
      markedBy(s);
      damage(s);
    });
    await expectRolledBack(path, { ...how, by: "9.9.9-test" });
    const old = await expectState(path, OLD);
    old.run("DELETE FROM child");
    old.run("DROP TRIGGER IF EXISTS no_mark");
    old.close();
    await expectState(path, NEW);
  });

  // Windows does not delete an open file.
  test.skipIf(process.platform === "win32")(
    "a database that the update made unreadable is replaced by the old one",
    async () => {
      const path = await oldDatabase();
      const onStep = (step: UpgradeStep) => {
        if (step !== "tested") return;
        rmSync(`${path}-wal`);
        writeFileSync(path, "not a database".repeat(1000));
        throw new Error("injected failure");
      };
      await expectRolledBack(path, { onStep });
    },
  );

  test("a restore that fails goes on at the next start", async () => {
    const path = await oldDatabase();
    const fails = (step: UpgradeStep) => {
      if (step === "migrated" || step === "restoring") throw new Error("injected failure");
    };
    await expect(open(path, NEW, fails)).rejects.toMatchObject({ code: "store.snapshot_failed" });
    expect(files(path)).toContain("node.db.restore");
    await expectState(path, OLD);
  });

  /** As a hostd from before ADR-0048 leaves it. */
  const unmarked = () => oldDatabase((s) => s.run("DROP TABLE schema_good"));

  test("a database that names no version asks for the version before this one", async () => {
    const path = await unmarked();
    await expect(open(path, NEW, failAt("migrated"))).rejects.toMatchObject({
      code: "store.rolled_back",
      message: expect.stringContaining("the version before this one"),
    });
    await expectState(path, OLD);
  });

  /** The older hostd knows nothing of snapshots and marks. It goes on with the database that it finds. */
  test.each<[string, UpgradeStep, UpgradeStep | "", readonly Migration[]]>([
    ["the snapshot was taken", "snapshot", "", OLD],
    ["the update failed without a change", "restoring", "snapshot", OLD],
    ["the snapshot was taken, and that hostd migrates it", "snapshot", "", NEW],
  ])("C-17 what an older hostd writes is kept: %s", async (_name, at, fail, known) => {
    const path = await unmarked();
    await runProgram(process.execPath, [CHILD, path, at, fail]);
    const older = (await connector(path, platform))();
    migrate(older, known);
    older.run("INSERT INTO child VALUES (1)");
    older.close();
    const store = await expectState(path, NEW);
    expect(store.all("SELECT a_id FROM child")).toEqual([{ a_id: 1 }]);
    expect(files(path).filter((f) => /snapshot|restore/.test(f))).toEqual([]);
  });
});

describe("the process stops", () => {
  const left: Record<UpgradeStep, string[]> = {
    copied: [".snapshot.tmp"],
    snapshot: [".snapshot"],
    migrated: [".snapshot"],
    tested: [".snapshot"],
    good: [".snapshot"],
    removed: [],
    restoring: [".restore"],
    cleared: [".restore"],
    restored: [],
  };
  const copiesLeft = (path: string) =>
    files(path)
      .filter((f) => !/-(wal|shm)$/.test(f))
      .map((f) => f.slice("node.db".length))
      .filter(Boolean);

  test.each([...UPDATE, ...RESTORE])(
    "at %s: the next start finds the old or the new state",
    async (at) => {
      const path = await oldDatabase();
      const before = readFileSync(path);
      await die(path, at, RESTORE.includes(at) ? "migrated" : "");
      expect(copiesLeft(path)).toEqual(left[at]);
      // The write-ahead log holds pages of the new state only.
      if (at === "migrated") expect(statSync(`${path}-wal`).size).toBeGreaterThan(0);
      if (at === "cleared") expect(files(path)).toEqual(["node.db", "node.db.restore"]);
      if (at === "restored") expect(readFileSync(path).equals(before)).toBe(true);

      const copy = tempPath();
      cpSync(dirname(path), dirname(copy), { recursive: true });
      (await expectState(path, NEW)).close();
      expect(files(path)).toEqual(["node.db"]);

      // The same stop again, but no further migration can succeed: a finished update stays.
      const steps: UpgradeStep[] = [];
      const again = open(copy, NEW, (step) => {
        steps.push(step);
        failAt("migrated")(step);
      });
      if (at === "good" || at === "removed") {
        (await again).close();
        expect(steps).not.toContain("migrated");
        await expectState(copy, NEW);
      } else {
        await expect(again).rejects.toMatchObject({ code: "store.rolled_back" });
        expect(files(copy)).toEqual(["node.db"]);
        expect(readFileSync(copy).equals(before)).toBe(true);
        await expectState(copy, OLD);
      }
    },
    30_000,
  );

  test("twice while the snapshot is put back", async () => {
    const path = await oldDatabase();
    await die(path, "restoring", "migrated");
    await die(path, "cleared");
    expect(files(path)).toEqual(["node.db", "node.db.restore"]);
    await expectState(path, NEW);
  }, 30_000);
});
