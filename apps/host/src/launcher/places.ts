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
import { emptied, killCgroup, removeCgroup } from "./cgroup";

export interface Places {
  readonly record: string;
  /** The parent of $SELF and $TMP. */
  readonly root: string;
  readonly group: string;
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
export function newPlaces(dataDir: string, parent: string) {
  const base = realpathSync(tmpdir());
  const data = realpathSync(dataDir);
  const home = realpathSync(homedir());
  if (isWithin(data, base)) {
    throw new Error("the temporary directory is inside the data directory");
  }
  const name = `hn-${randomBytes(8).toString("hex")}`;
  const records = join(data, "children");
  mkdirSync(records, { recursive: true, mode: 0o700 });
  const places = { record: join(records, name), root: join(base, name), group: join(parent, name) };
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

/** Kills what is left in the group and removes everything. The record stays if anything else does. */
export async function clear({ record, root, group }: Places) {
  killCgroup(group);
  const empty = await emptied(group, KILL_MS);
  const gone = empty && [removeCgroup(group), removeDirectory(root)].every(Boolean);
  return { empty, removed: gone && remove(record) };
}

/** Removes what a hostd that is no longer running left behind. False if a child of it still runs. */
export async function clearLeftovers(dataDir: string): Promise<boolean> {
  const records = join(dataDir, "children");
  let names: string[];
  try {
    names = readdirSync(records).filter((name) => NAME.test(name));
  } catch {
    return true; // The first child of this node, or a missing data directory, which newPlaces refuses.
  }
  const empty = await Promise.all(
    names.map(async (name) => {
      const record = join(records, name);
      const left = readRecord(record);
      if (left === undefined || isRunning(left.owner)) return true;
      return (await clear({ record, ...left })).empty;
    }),
  );
  return empty.every(Boolean);
}

/** Undefined for a record that the launcher cannot have written. It is left alone. */
function readRecord(record: string) {
  try {
    const { root, group, owner } = JSON.parse(readFileSync(record, "utf8"));
    const ours = (path: unknown): path is string =>
      typeof path === "string" && isAbsolute(path) && basename(path) === basename(record);
    if (!ours(root) || !ours(group) || !Number.isInteger(owner.pid) || owner.pid < 1) return;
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

/** When a process started, in clock ticks since the boot. Null for a dead one, and where there is no /proc. */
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

/** Only a real directory of this user: anything else in its place is not what the launcher made. */
function removeDirectory(path: string): boolean {
  try {
    const found = lstatSync(path, { throwIfNoEntry: false });
    if (found === undefined) return true;
    if (!found.isDirectory() || found.uid !== process.getuid?.()) return false;
    if (remove(path)) return true;
    openDirectories(path);
    return remove(path);
  } catch {
    return false; // It cannot be looked at, so it stays, and its record with it.
  }
}

/** Nothing can be deleted from a read-only directory, and a server's files or a child can bring one. */
function openDirectories(path: string): void {
  chmodSync(path, 0o700);
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    if (entry.isDirectory()) openDirectories(join(path, entry.name));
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
