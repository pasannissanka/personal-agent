import {
  chmodSync,
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  fsyncSync,
  openSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { dirname } from "node:path";
import pkg from "../../package.json";
import { StoreError } from "./errors";
import { protectEventLog } from "./event-log";
import {
  currentMark,
  type Migration,
  markGood,
  migrate,
  pendingMigrations,
  schemaVersion,
  UNPROVEN,
} from "./migrations";
import { checkDatabase, selfTest } from "./self-test";
import type { Store } from "./sqlite";

export type UpgradeStep =
  | "copied"
  | "snapshot"
  | "migrated"
  | "tested"
  | "good"
  | "removed"
  | "restoring"
  | "cleared"
  | "restored";

export interface SafeOpen {
  path: string;
  connect: () => Store;
  migrations: readonly Migration[];
  /** Whether the migrations are those of hostd, which have the event log. */
  hasEventLog: boolean;
  onStep: (step: UpgradeStep) => void;
}

const filesOf = (path: string) => ({
  /** A copy that may be incomplete. */
  draft: `${path}.snapshot.tmp`,
  /** The database before the update that is under way. */
  snapshot: `${path}.snapshot`,
  /** The same file, once it is certain that it goes back. */
  restore: `${path}.restore`,
});

function sync(path: string, flags: string): void {
  const file = openSync(path, flags);
  try {
    fsyncSync(file);
  } finally {
    closeSync(file);
  }
}

/** Makes a rename or removal survive a power cut. Windows cannot do this; NTFS keeps the order of such changes. */
function syncDirectory(path: string): void {
  if (process.platform !== "win32") sync(dirname(path), "r");
}

/** Removes a copy that is not needed any more. One that stays does no harm, and the next start tries again. */
function discard(copy: string): void {
  try {
    rmSync(copy, { force: true });
  } catch {
    // Not worth refusing to start for.
  }
}

function codeOf(error: unknown): string {
  const code = error instanceof Error && "code" in error ? error.code : undefined;
  return typeof code === "string" ? code : "unknown error";
}

/** Copies the closed database. */
function takeSnapshot({ path, onStep }: SafeOpen): void {
  const { draft, snapshot } = filesOf(path);
  try {
    // The last connection to close empties the WAL. If it did not, the file alone is not the whole database.
    if ((statSync(`${path}-wal`, { throwIfNoEntry: false })?.size ?? 0) > 0) {
      const detail = "the disk is full, or another program has the database open";
      throw new StoreError("store.snapshot_failed", detail);
    }
    copyFileSync(path, draft, constants.COPYFILE_FICLONE);
    chmodSync(draft, 0o600);
    sync(draft, "r+");
    onStep("copied");
    renameSync(draft, snapshot);
    syncDirectory(path);
  } catch (error) {
    discard(draft);
    if (error instanceof StoreError) throw error;
    const detail = `the database was not updated, because it could not be copied (${codeOf(error)})`;
    throw new StoreError("store.snapshot_failed", detail);
  }
}

/** Puts the snapshot back, or goes on with that. The database must be closed. */
function restore({ path, onStep }: SafeOpen): void {
  const files = filesOf(path);
  try {
    if (!existsSync(files.restore)) {
      renameSync(files.snapshot, files.restore);
      syncDirectory(path);
    }
    onStep("restoring");
    // SQLite could replay the WAL of the new state into the old file.
    for (const suffix of ["-wal", "-shm"]) rmSync(path + suffix, { force: true });
    syncDirectory(path);
    onStep("cleared");
    renameSync(files.restore, path);
    syncDirectory(path);
    onStep("restored");
  } catch (error) {
    const detail = `the database from before the update is not back yet (${codeOf(error)}): start again`;
    throw new StoreError("store.snapshot_failed", detail);
  }
}

/**
 * Ends an update that was cut off. The snapshot goes back only over a database that is marked unproven. Any other one
 * is newer: the update changed nothing or was finished, or a hostd that knows no snapshots has migrated it since.
 */
function recover(open: SafeOpen): Store {
  const { path, connect } = open;
  const files = filesOf(path);
  if (existsSync(files.restore)) restore(open);
  const store = connect();
  try {
    discard(files.draft);
    if (!existsSync(files.snapshot)) return store;
    if (currentMark(store) !== UNPROVEN) {
      discard(files.snapshot);
      return store;
    }
  } catch (error) {
    store.close();
    throw error;
  }
  store.close();
  restore(open);
  return connect();
}

function prepare(store: Store, { migrations, hasEventLog }: SafeOpen, isUpdate: boolean): void {
  migrate(store, migrations, isUpdate);
  if (hasEventLog) protectEventLog(store);
}

/** Whether an update that just failed left no trace. When that cannot be read, the snapshot is the safe choice. */
function isUntouched({ connect }: SafeOpen): boolean {
  let store: Store | undefined;
  try {
    store = connect();
    return currentMark(store) !== UNPROVEN;
  } catch {
    return false;
  } finally {
    store?.close();
  }
}

/** Migrates a database that is in use. Afterwards it is in the new state and good, or back in the old one. */
async function update(open: SafeOpen, old: { version: number; hostd: string | undefined }) {
  const { path, connect, onStep } = open;
  takeSnapshot(open);
  let store: Store | undefined;
  try {
    onStep("snapshot");
    store = connect();
    prepare(store, open, true);
    onStep("migrated");
    await selfTest();
    checkDatabase(store);
    onStep("tested");
    markGood(store, pkg.version);
  } catch (error) {
    store?.close();
    if (isUntouched(open)) discard(filesOf(path).snapshot);
    else restore(open);
    const run = old.hostd ? `hostd ${old.hostd}` : "the version before this one";
    const detail = `the update of the database failed (${codeOf(error)}), and it is back at version ${old.version}: run ${run}`;
    const sqliteCode = error instanceof StoreError ? error.sqliteCode : undefined;
    throw new StoreError("store.rolled_back", detail, sqliteCode);
  }
  try {
    onStep("good");
    discard(filesOf(path).snapshot);
    onStep("removed");
    return store;
  } catch (error) {
    store.close();
    throw error;
  }
}

/** Opens and migrates the database so that no failure and no power cut leaves a half-made update (ADR-0048). */
export async function openSafely(open: SafeOpen): Promise<Store> {
  const store = recover(open);
  try {
    const version = schemaVersion(store);
    if (version === 0 || pendingMigrations(store, open.migrations).length === 0) {
      prepare(store, open, false);
      markGood(store, pkg.version);
      return store;
    }
    const old = { version, hostd: currentMark(store) };
    store.close();
    return await update(open, old);
  } catch (error) {
    store.close();
    throw error;
  }
}
