/**
 * What one child has on disk: a directory, a cgroup, and a record of both in the data directory. The record is
 * written first, so that after a crash of hostd the first launch of the next one finds and removes the rest (C-06).
 */
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, isAbsolute, join, relative, sep } from "node:path";
import { childrenUp } from "./beside";
import { emptied, killCgroup, removeCgroup } from "./cgroup";
import { IS_WINDOWS } from "./windows";

export interface Places {
  readonly record: string;
  /** The parent of $SELF and $TMP. */
  readonly root: string;
  /** Null on Windows, which has none. */
  readonly group: string | null;
}

/** How long a killed child may take to be gone. */
export const KILL_MS = 5000;
const NAME = /^hn-[0-9a-f]+$/;

/** Whether `path` is `dir` or somewhere in it. Both must be real paths. */
export function isWithin(dir: string, path: string): boolean {
  const below = relative(dir, path);
  return below !== ".." && !below.startsWith(`..${sep}`) && !isAbsolute(below);
}

/** Names for a new child, recorded but not made. No caller can choose one, so none can point at other files (C-08). */
export function newPlaces(dataDir: string, parent: string | null) {
  // `.native`: on Windows the plain one keeps short names, which hn-jail refuses.
  const base = realpathSync.native(tmpdir());
  const data = realpathSync.native(dataDir);
  const home = realpathSync.native(homedir());
  if (isWithin(data, base)) {
    throw new Error("the temporary directory is inside the data directory");
  }
  const name = `hn-${randomBytes(8).toString("hex")}`;
  const records = join(data, "children");
  mkdirSync(records, { recursive: true, mode: 0o700 });
  const group = parent === null ? null : join(parent, name);
  const places = { record: join(records, name), root: join(base, name), group };
  const owner = { pid: process.pid, start: startOf(process.pid) };
  // Complete or not there at all: another hostd may be reading the records right now.
  const draft = join(records, `.${name}`);
  writeFileSync(draft, JSON.stringify({ root: places.root, group: places.group, owner }), {
    flag: "wx",
    mode: 0o600,
  });
  renameSync(draft, places.record);
  return { ...places, home };
}

export function makeDirectories({ root }: Places) {
  const [own, tmp] = [join(root, "self"), join(root, "tmp")];
  for (const dir of [root, own, tmp]) mkdirSync(dir, { mode: 0o700 });
  return { own, tmp };
}

/**
 * Kills what is left in the group and removes everything. The record stays if anything else does. `mine`: see
 * `removeDirectory`.
 */
export async function clear({ record, root, group }: Places, mine: 0 | 1) {
  if (group === null) {
    // The caller saw hn-jail end, or hostd is gone and hn-jail ends with it. Windows ends the child with it, which can
    // take a moment, and some files cannot be deleted before that. A hostile child can lock hostd's user out of a
    // directory that it made: that one stays, with the record, and keeps no other child from starting.
    const end = Date.now() + KILL_MS;
    let gone = removeDirectory(root, mine);
    while (!gone && Date.now() < end) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      gone = removeDirectory(root, mine);
    }
    return { empty: true, removed: gone && remove(record) };
  }
  killCgroup(group);
  const empty = await emptied(group, KILL_MS);
  const gone = empty && [removeCgroup(group), removeDirectory(root, mine)].every(Boolean);
  return { empty, removed: gone && remove(record) };
}

/**
 * Removes what a hostd that is no longer running left behind. `empty` is false if a child of it still runs, `removed` if
 * something stays. That can also be because its pid is in use again (see `startOf`).
 */
export async function clearLeftovers(dataDir: string) {
  const records = join(dataDir, "children");
  let names: string[];
  try {
    names = readdirSync(records).filter((name) => NAME.test(name));
  } catch {
    return { empty: true, removed: true }; // The first child of this node, or a missing data directory, which newPlaces refuses.
  }
  const all = await Promise.all(
    names.map(async (name) => {
      const record = join(records, name);
      const left = readRecord(record);
      if (left === undefined || isRunning(left.owner)) return { empty: true, removed: false };
      return clear({ record, ...left }, 0);
    }),
  );
  return { empty: all.every((it) => it.empty), removed: all.every((it) => it.removed) };
}

/** Undefined for a record that the launcher cannot have written. It is left alone. */
function readRecord(record: string) {
  try {
    const { root, group, owner } = JSON.parse(readFileSync(record, "utf8"));
    const ours = (path: unknown): path is string =>
      typeof path === "string" && isAbsolute(path) && basename(path) === basename(record);
    if (
      !ours(root) ||
      !(IS_WINDOWS ? group === null : ours(group)) ||
      !Number.isInteger(owner.pid) ||
      owner.pid < 1
    )
      return;
    return { root, group, owner: { pid: owner.pid as number, start: owner.start as unknown } };
  } catch {
    return;
  }
}

/** A process ID can be used again; together with its start time it cannot. */
function isRunning({ pid, start }: { pid: number; start: unknown }): boolean {
  try {
    process.kill(pid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
  }
  return startOf(pid) === start;
}

/**
 * When a process started, in clock ticks since the boot. Null for a dead one, and where there is no /proc. There a pid
 * that is used again counts as the old hostd, so its records wait for a later start of hostd. No child of it runs then.
 */
function startOf(pid: number): string | null {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    // The second field, the program's name, can hold spaces and brackets. This is the 22nd.
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    // Z: killed, but its parent has not collected it yet.
    return fields[0] === "Z" ? null : (fields[19] ?? null);
  } catch {
    return null;
  }
}

/**
 * Only a real directory of this user: anything else in its place is not what the launcher made. On Windows a second
 * hostile child can put a link in place of a directory while this runs. `rmSync` does not follow one, whenever it
 * comes (places.bun.test.ts); `openDirectories` would, so it runs only when no other child is up. `mine` is how
 * many of `childrenUp` are the owner of this directory. What it would have opened stays, with the record, and the next
 * hostd tries again.
 */
export function removeDirectory(path: string, mine: 0 | 1): boolean {
  try {
    const found = lstatSync(path, { throwIfNoEntry: false });
    if (found === undefined) return true;
    if (!found.isDirectory() || found.uid !== (process.getuid?.() ?? found.uid)) return false;
    if (remove(path)) return true;
    if (childrenUp && childrenUp.size > mine) return false;
    openDirectories(path);
    return remove(path);
  } catch {
    return false; // It cannot be looked at, so it stays, and its record with it.
  }
}

/** Nothing can be deleted from a read-only directory, and on Windows no read-only file. A server's files or a child can
 * bring one. Goes by names, so nobody else may change them meanwhile. */
export function openDirectories(path: string): void {
  chmodSync(path, 0o700);
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    if (entry.isDirectory()) openDirectories(join(path, entry.name));
    else if (IS_WINDOWS && entry.isFile()) chmodSync(join(path, entry.name), 0o600);
  }
}

/** Deletes a link that a child left, never what it points to. Says whether everything is gone. */
function remove(path: string): boolean {
  try {
    rmSync(path, { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
}
