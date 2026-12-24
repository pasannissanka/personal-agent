/**
 * Resource limits from outside the child: one cgroup v2 directory each (C-08, ADR-0041). The launcher makes it
 * and hn-jail joins it before it starts anything, so whatever a child starts is counted and killed with it.
 */
import fs from "node:fs";
import { join } from "node:path";

export interface Limits {
  readonly memMb: number;
  /** Processes and threads, those of bubblewrap and hn-jail included. */
  readonly pids: number;
  /** How many processors' worth of time it can use at once. */
  readonly cpus: number;
}

const MOUNT = "/sys/fs/cgroup";
const CGROUP2 = 0x63677270;
const PERIOD_US = 100_000;
let own: string | undefined;

/**
 * hostd's own cgroup, ready to be divided. The kernel sets limits only below a group that holds no process, so
 * hostd first moves itself, and nobody else, into a leaf of it.
 */
export function ownCgroup(): string {
  if (own === undefined) {
    const path = /^0::(\/.*)$/m.exec(fs.readFileSync("/proc/self/cgroup", "utf8"))?.[1];
    if (path === undefined) throw new Error("no cgroup v2");
    const group = join(MOUNT, path);
    requireCgroup2(group);
    fs.mkdirSync(join(group, "hostd"), { recursive: true });
    fs.writeFileSync(join(group, "hostd", "cgroup.procs"), String(process.pid));
    // Kept even if the group turns out to be shared: after the move, /proc names the leaf.
    own = group;
  }
  // The kernel itself refuses to divide a group with processes in it, except the root one.
  if (fs.readFileSync(join(own, "cgroup.procs"), "utf8") !== "") throw new Error("shared cgroup");
  return own;
}

/** Makes `group` with its limits. Throws when the kernel does not take one of them. */
export function makeCgroup(parent: string, group: string, limits: Limits): void {
  // In any other directory the files below would be ordinary ones, and limit nothing.
  requireCgroup2(parent);
  fs.writeFileSync(join(parent, "cgroup.subtree_control"), "+memory +pids +cpu");
  fs.mkdirSync(group);
  const values = {
    "memory.max": limits.memMb * 1024 * 1024,
    "memory.swap.max": 0,
    "memory.oom.group": 1,
    "pids.max": limits.pids,
    "cpu.max": `${limits.cpus * PERIOD_US} ${PERIOD_US}`,
  };
  for (const [file, value] of Object.entries(values)) {
    fs.writeFileSync(join(group, file), String(value));
  }
}

function requireCgroup2(path: string): void {
  if (fs.statfsSync(path).type !== CGROUP2) throw new Error("not a cgroup v2 directory");
}

/** The processor time that the group has used, in microseconds. NaN if the kernel does not say. */
export function cpuTime(group: string): number {
  try {
    const stat = fs.readFileSync(join(group, "cpu.stat"), "utf8");
    return Number(/^usage_usec (\d+)$/m.exec(stat)?.[1] ?? Number.NaN);
  } catch {
    return Number.NaN;
  }
}

/** Kills everything in the group. Whether that worked is what `emptied` says. */
export function killCgroup(group: string): void {
  try {
    fs.writeFileSync(join(group, "cgroup.kill"), "1");
  } catch {
    // It was never made or is gone; or it cannot be killed, and stays populated.
  }
}

/** Waits until no process is left in the group. */
export async function emptied(group: string, timeoutMs: number): Promise<boolean> {
  for (const end = Date.now() + timeoutMs; ; ) {
    try {
      if (/^populated 0$/m.test(fs.readFileSync(join(group, "cgroup.events"), "utf8"))) return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ENOENT";
    }
    if (Date.now() >= end) return false;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

export function removeCgroup(group: string): boolean {
  try {
    fs.rmdirSync(group);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT";
  }
}
