/**
 * hostd module `launcher`. Owning workstream: WS03. Constraints: C-06, C-07, C-08, C-09.
 * The only place that starts a process, and only through hn-jail (crates/hn-jail/README.md).
 * Architecture: docs/architecture/07-sandbox-and-egress.md.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";
import type { Duplex, Readable } from "node:stream";

export type ChildKind = "agentd" | "engined";

export type LaunchErrorCode =
  | "launcher.unknown_child"
  | "launcher.relative_path"
  | "launcher.unsafe_directory"
  | "launcher.refused"
  | "launcher.no_status"
  | "launcher.timeout";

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
  /** How long hn-jail may take to report. */
  readonly timeoutMs?: number;
}

export interface LaunchedChild {
  readonly kind: ChildKind;
  /** The host's end of the child's only socket; the child's identity (C-09). Null when its profile has no network. */
  readonly socket: Duplex | null;
  /** Resolves when the child is gone. `removed` is false if its directories could not be deleted. */
  readonly exited: Promise<{ readonly removed: boolean }>;
  stop(): void;
}

/** Whether the profile of a kind has network: the child then gets one socket to hostd (C-08, C-09). */
const HAS_SOCKET: ReadonlyMap<string, boolean> = new Map<ChildKind, boolean>([
  ["agentd", true],
  ["engined", false],
]);
const STARTED = '{"status":"started"}\n';
const REFUSED = /^\{"status":"refused","code":"([a-z-]{1,40})","reason":"([^"\\\n]*)"\}\n$/;
const LONGEST_STATUS = 4096;

export async function launch(options: LaunchOptions): Promise<LaunchedChild> {
  const { kind, jail, exe, dataDir, timeoutMs = 10_000 } = options;
  const hasSocket = HAS_SOCKET.get(kind);
  if (hasSocket === undefined) {
    throw new LaunchError("launcher.unknown_child", "this kind of child has no jail profile");
  }
  if (!isAbsolute(jail) || !isAbsolute(exe)) {
    // A bare name would let the search path choose the sandbox (C-06).
    throw new LaunchError("launcher.relative_path", "hn-jail and the child need absolute paths");
  }
  const { root, own, tmp, home } = makeDirectories(dataDir);
  let child: ChildProcess;
  try {
    child = spawn(jail, ["run", kind, exe, own, tmp, home, "--"], {
      cwd: "/",
      // A process group of its own, so that everything hn-jail started so far can be killed at once.
      detached: true,
      env: pick(["LANG", "TZ"]),
      // No stdio: Bun's "pipe" is a socket, and a child may have no socket but its own (C-09).
      stdio: ["ignore", "ignore", "ignore", "pipe", ...(hasSocket ? ["pipe" as const] : [])],
    });
  } catch {
    remove(root);
    throw new LaunchError("launcher.no_status", "hn-jail could not be started");
  }
  const socket = (child.stdio[4] ?? null) as Duplex | null;
  let ended = false;
  const stop = () => {
    // After the exit the pid is free, and may by now name a process of somebody else.
    if (!ended) killGroup(child.pid);
    socket?.destroy();
  };
  // Without a listener, a write to a child that is gone would end hostd.
  socket?.on("error", stop);
  const exited = new Promise<{ removed: boolean }>((resolve) => {
    const gone = () => {
      if (ended) return;
      stop();
      ended = true;
      resolve({ removed: remove(root) });
    };
    child.on("exit", gone);
    child.on("error", gone);
  });
  try {
    checkStatus(await readStatus(child, timeoutMs));
  } catch (error) {
    stop();
    await exited;
    throw error;
  }
  return { kind, socket, exited, stop };
}

/** New directories for one child. No caller can name one, so none can point at other files (C-08). */
function makeDirectories(dataDir: string) {
  let base: string;
  let data: string;
  let home: string;
  try {
    base = realpathSync(tmpdir());
    data = realpathSync(dataDir);
    home = realpathSync(homedir());
  } catch {
    throw new LaunchError(
      "launcher.unsafe_directory",
      "the temporary, data or home directory is missing",
    );
  }
  const below = relative(data, base);
  if (below !== ".." && !below.startsWith(`..${sep}`) && !isAbsolute(below)) {
    throw new LaunchError(
      "launcher.unsafe_directory",
      "the temporary directory is inside the data directory",
    );
  }
  let root: string | undefined;
  try {
    root = mkdtempSync(join(base, "hn-"));
    const [own, tmp] = [join(root, "self"), join(root, "tmp")];
    mkdirSync(own, { mode: 0o700 });
    mkdirSync(tmp, { mode: 0o700 });
    return { root, own, tmp, home };
  } catch {
    if (root !== undefined) remove(root);
    throw new LaunchError("launcher.unsafe_directory", "the child's directories could not be made");
  }
}

/** Deletes a link that a child left, never what it points to. Says whether everything is gone. */
function remove(root: string): boolean {
  try {
    rmSync(root, { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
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
    // Nothing is left in the group.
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
