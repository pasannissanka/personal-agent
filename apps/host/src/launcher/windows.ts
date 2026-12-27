/**
 * What differs on Windows, where hn-jail itself limits a child, with a job object that it also ends it with (ADR-0052).
 * hostd has no handle to that object: it ends hn-jail, and Windows then ends all that runs in the job.
 */
import { realpathSync } from "node:fs";
import { cpus as allProcessors } from "node:os";
import type { Limits } from "./cgroup";

export const IS_WINDOWS = process.platform === "win32";

/** The items that tell hn-jail the limits. It counts processes, not threads, and does not count itself. */
export function limitItems({ memMb, pids, cpus }: Limits, processors = allProcessors().length) {
  // In hundredths of a percent of all processors together. Rounded down, so that `usedAtMost` holds.
  const rate = Math.max(1, Math.floor((Math.min(cpus, processors) / processors) * 10_000));
  return [`memory:${memMb * 1024 * 1024}`, `processes:${pids}`, `cpu-rate:${rate}`];
}

/** Programs have their extension in their name. */
export function programPath(path: string, isWindows = IS_WINDOWS): string {
  return isWindows && !/\.exe$/i.test(path) ? `${path}.exe` : path;
}

/** hn-jail takes only the real name of a file. It refuses one that is not there. */
export function realName(path: string): string {
  if (!IS_WINDOWS) return path;
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
}
