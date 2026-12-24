/**
 * hostd module `launcher`. Owning workstream: WS03. Constraints: C-06, C-07, C-08, C-09.
 * The only place that starts a process, and only through hn-jail (crates/hn-jail/README.md).
 * Architecture: docs/architecture/07-sandbox-and-egress.md.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { isAbsolute } from "node:path";
import type { Duplex, Readable } from "node:stream";
import { killCgroup, type Limits, makeCgroup, ownCgroup } from "./cgroup";
import { clear, clearLeftovers, KILL_MS, makeDirectories, newPlaces } from "./places";

export type ChildKind = "agentd" | "engined";

export type LaunchErrorCode =
  | "launcher.unknown_child"
  | "launcher.relative_path"
  | "launcher.unsafe_directory"
  | "launcher.no_limits"
  | "launcher.refused"
  | "launcher.no_status"
  | "launcher.timeout"
  | "launcher.kill_failed";

export class LaunchError extends Error {
  override readonly name = "LaunchError";
  readonly code: LaunchErrorCode;
  /** hn-jail's own code, such as `userns-blocked`, when it refused. */
  readonly jailCode: string | undefined;
  /** hn-jail's explanation. It can hold a path: show it to the owner, never log it (C-26). */
  readonly jailReason: string | undefined;

  constructor(code: LaunchErrorCode, detail: string, jailCode?: string, jailReason?: string) {
    super(`${code}: ${detail}`);
    this.code = code;
    this.jailCode = jailCode;
    this.jailReason = jailReason;
  }
}

export interface LaunchOptions {
  readonly kind: ChildKind;
  /** Absolute path of the hn-jail binary. */
  readonly jail: string;
  /** Absolute path of the child's binary. */
  readonly exe: string;
  /** Where hostd keeps its database and key file. No child directory may overlap it. */
  readonly dataDir: string;
  /**
   * The cgroup v2 directory that hostd may divide among its children. By default its own, which must be delegated
   * to it and hold no other process.
   */
  readonly cgroup?: string;
  /** How long hn-jail may take to report. */
  readonly timeoutMs?: number;
}

export interface LaunchedChild {
  readonly kind: ChildKind;
  /** The host's end of the child's only socket; the child's identity (C-09). Null when its profile has no network. */
  readonly socket: Duplex | null;
  /** Resolves when the child is gone. `removed` is false if its directories or its cgroup are still there. */
  readonly exited: Promise<{ readonly removed: boolean }>;
  /** Kills the child. Rejects with `launcher.kill_failed` if anything of it still runs after some seconds. */
  stop(): Promise<void>;
}

/**
 * What each kind gets. `socket`: whether its profile has network, and so one socket to hostd (C-08, C-09).
 * A kind with a manifest is not here: nothing would enforce its other limits yet (WS03-P1-09).
 */
const KINDS: ReadonlyMap<string, { readonly socket: boolean; readonly limits: Limits }> = new Map([
  ["agentd", { socket: true, limits: { memMb: 1024, pids: 256, cpus: 1 } }],
  ["engined", { socket: false, limits: { memMb: 1024, pids: 64, cpus: 1 } }],
]);
const NO_LIMITS = "hostd has no cgroup of its own in which it can limit a child";
const NO_DIRECTORIES = "the child's directories are missing, unsafe or could not be made";
const STARTED = '{"status":"started"}\n';
const REFUSED = /^\{"status":"refused","code":"([a-z-]{1,40})","reason":"([^"\\\n]*)"\}\n$/;
const LONGEST_STATUS = 4096;

export async function launch(options: LaunchOptions): Promise<LaunchedChild> {
  const { kind, jail, exe, dataDir, timeoutMs = 10_000 } = options;
  const allowed = KINDS.get(kind);
  if (allowed === undefined) {
    throw new LaunchError("launcher.unknown_child", "this kind of child has no jail profile");
  }
  if (!isAbsolute(jail) || !isAbsolute(exe)) {
    // A bare name would let the search path choose the sandbox (C-06).
    throw new LaunchError("launcher.relative_path", "hn-jail and the child need absolute paths");
  }
  await clearedLeftovers(dataDir);
  const parent = attempt("launcher.no_limits", NO_LIMITS, () => options.cgroup ?? ownCgroup());
  const places = attempt("launcher.unsafe_directory", NO_DIRECTORIES, () =>
    newPlaces(dataDir, parent),
  );
  let child: ChildProcess;
  try {
    const { own, tmp } = attempt("launcher.unsafe_directory", NO_DIRECTORIES, () =>
      makeDirectories(places),
    );
    const join = attempt("launcher.no_limits", NO_LIMITS, () => {
      makeCgroup(parent, places.group, allowed.limits);
      return openSync(`${places.group}/cgroup.procs`, "w");
    });
    try {
      child = spawn(jail, ["run", kind, exe, own, tmp, places.home, "--"], {
        cwd: "/",
        // A process group of its own: until hn-jail has joined the cgroup, this is how to kill it.
        detached: true,
        env: pick(["LANG", "TZ"]),
        // No stdio: Bun's "pipe" is a socket, and a child may have no socket but its own (C-09).
        stdio: ["ignore", "ignore", "ignore", "pipe", allowed.socket ? "pipe" : "ignore", join],
      });
    } catch {
      throw new LaunchError("launcher.no_status", "hn-jail could not be started");
    } finally {
      closeSync(join);
    }
  } catch (error) {
    await clear(places);
    throw error;
  }
  const socket = allowed.socket ? ((child.stdio[4] ?? null) as Duplex | null) : null;
  let ended = false;
  const kill = () => {
    // After the exit the pid is free, and may by now name a process of somebody else.
    if (!ended) killGroup(child.pid);
    killCgroup(places.group);
    socket?.destroy();
  };
  // Without a listener, a write to a child that is gone would end hostd.
  socket?.on("error", kill);
  const exit = new Promise<void>((resolve) => {
    const gone = () => {
      if (ended) return;
      kill();
      ended = true;
      resolve();
    };
    child.on("exit", gone);
    child.on("error", gone);
  });
  const cleared = exit.then(() => clear(places));
  const stop = async () => {
    if (!ended) kill();
    // Only the exit and an empty cgroup show that the kill worked.
    if (!(await within(KILL_MS, exit)) || !(await cleared).empty) {
      throw new LaunchError("launcher.kill_failed", "a child that was killed is still running");
    }
  };
  try {
    checkStatus(await readStatus(child, timeoutMs));
  } catch (error) {
    await stop();
    throw error;
  }
  return { kind, socket, exited: cleared.then(({ removed }) => ({ removed })), stop };
}

const cleanups = new Map<string, Promise<boolean>>();

/** Before the first child of each data directory, and again until nothing of an earlier hostd runs. */
async function clearedLeftovers(dataDir: string): Promise<void> {
  const cleanup = cleanups.get(dataDir) ?? clearLeftovers(dataDir);
  cleanups.set(dataDir, cleanup);
  if (await cleanup) return;
  cleanups.delete(dataDir);
  throw new LaunchError("launcher.kill_failed", "a child of an earlier hostd is still running");
}

/** The cause can hold a path, so it is not in the message (C-26). */
function attempt<T>(code: LaunchErrorCode, detail: string, run: () => T): T {
  try {
    return run();
  } catch {
    throw new LaunchError(code, detail);
  }
}

/** Whether something happened in time. */
async function within(timeoutMs: number, event: Promise<void>): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs);
  });
  const result = await Promise.race([event.then(() => true), late]);
  clearTimeout(timer);
  return result;
}

function pick(names: readonly string[]): Record<string, string> {
  return Object.fromEntries(
    names.flatMap((name) => {
      const value = process.env[name];
      return value === undefined ? [] : [[name, value]];
    }),
  );
}

function killGroup(pid: number | undefined): void {
  if (pid === undefined) return;
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // Nothing is left in the group, or it may not be killed: then no exit follows, and stop() says so.
  }
}

/** Everything hn-jail wrote to its status channel, up to the end of it. */
function readStatus(child: ChildProcess, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const fail = (code: LaunchErrorCode, detail: string) => {
      clearTimeout(timer);
      reject(new LaunchError(code, detail));
    };
    const timer = setTimeout(
      () => fail("launcher.timeout", `hn-jail did not report within ${timeoutMs} ms`),
      timeoutMs,
    );
    child.once("error", () => fail("launcher.no_status", "hn-jail could not be started"));
    const channel = child.stdio[3] as Readable | null | undefined;
    if (!channel) return;
    let text = "";
    channel.setEncoding("utf8");
    channel.on("data", (chunk: string) => {
      text += chunk;
      if (text.length > LONGEST_STATUS) fail("launcher.no_status", "the status is too long");
    });
    channel.on("error", () => fail("launcher.no_status", "the status channel failed"));
    channel.once("end", () => {
      clearTimeout(timer);
      resolve(text);
    });
  });
}

/** Only the exact line counts. The exit code says nothing: a child may use any (C-07). */
function checkStatus(text: string): void {
  if (text === STARTED) return;
  const [, code, reason] = REFUSED.exec(text) ?? [];
  if (code !== undefined) {
    throw new LaunchError("launcher.refused", `hn-jail says ${code}`, code, reason);
  }
  throw new LaunchError("launcher.no_status", "hn-jail ended without a valid status line");
}
