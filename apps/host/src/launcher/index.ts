/**
 * hostd module `launcher`. Owning workstream: WS03. Constraints: C-06, C-07, C-08, C-09.
 * The only place that starts a process, and only through hn-jail (crates/hn-jail/README.md).
 * Architecture: docs/architecture/07-sandbox-and-egress.md.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { closeSync, openSync, promises } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import type { Duplex, Readable, Writable } from "node:stream";
import { DataClass } from "@hn/spec-schema";
import { childrenUp, type Marks } from "./beside";
import { cpuTime, killCgroup, type Limits, makeCgroup, ownCgroup } from "./cgroup";
import {
  carriedSecrets,
  checkedFiles,
  narrowing,
  resolveExe,
  resolveSelf,
  type Secrets,
  type ServerManifest,
} from "./manifest";
import {
  clear,
  clearLeftovers,
  KILL_MS,
  makeDirectories,
  newPlaces,
  openDirectories,
} from "./places";
import { IS_WINDOWS, limitItems, programPath, realName } from "./windows";

export { Beside, childrenUp } from "./beside";

export type ChildKind = "agentd" | "engined";

export type LaunchErrorCode =
  | "launcher.unknown_child"
  | "launcher.program_variable"
  | "launcher.relative_path"
  | "launcher.unsafe_directory"
  | "launcher.no_limits"
  | "launcher.refused"
  | "launcher.no_status"
  | "launcher.timeout"
  | "launcher.kill_failed"
  | "launcher.exceeds_profile"
  | "launcher.secrets_mismatch"
  | "launcher.call_timeout"
  | "launcher.call_cpu"
  | "launcher.output_too_large"
  | "launcher.aborted"
  | "launcher.exited";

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

/**
 * The programs that hostd starts: those in its own folder. The variables are for a checkout. A built hostd refuses them,
 * else a line in a shell profile could put another program in the place of the jail (C-07).
 */
export function programsOf(
  env: Readonly<Record<string, string | undefined>>,
  // Only a clear no makes it a checkout.
  isBuilt = Bun.isStandaloneExecutable !== false,
) {
  const programOf = (name: string, variable: string) => {
    const other = env[variable];
    if (other && isBuilt) {
      const why = "is set, but an installed hostd starts only the programs in its own folder";
      throw new LaunchError("launcher.program_variable", `${variable} ${why}`);
    }
    return other || join(dirname(process.execPath), name);
  };
  return {
    jail: programOf("hn-jail", "HN_JAIL_BIN"),
    agentd: programOf("agentd", "HN_AGENTD_BIN"),
    engined: programOf("engined", "HN_ENGINED_BIN"),
  };
}

interface CommonOptions {
  /** Absolute path of the hn-jail binary. */
  readonly jail: string;
  /** Where hostd keeps its database and key file. No child directory may overlap it. */
  readonly dataDir: string;
  /**
   * The cgroup v2 directory that hostd may divide among its children. By default its own, which must be delegated
   * to it and hold no other process. Not used on Windows, where hn-jail limits the child.
   */
  readonly cgroup?: string;
  /** How long hn-jail may take to report. */
  readonly timeoutMs?: number;
}

export interface LaunchOptions extends CommonOptions {
  readonly kind: ChildKind;
  /** Absolute path of the child's binary. */
  readonly exe: string;
}

export interface EngineOptions extends CommonOptions {
  /** Absolute path of engined. */
  readonly exe: string;
  readonly signal?: AbortSignal;
  /** For tests. */
  readonly limits?: { readonly callMs?: number; readonly maxBytes?: number };
}

/** The caller has checked that `files` is what the owner approved (C-16). The launcher does not. */
export interface ServerOptions extends CommonOptions {
  /** The server's binary: an absolute path, or one that starts with `$SELF/`. */
  readonly exe: string;
  /** Every user of the machine can read these. A leading `$SELF` becomes the real path. */
  readonly args: readonly string[];
  /** Absolute path of the server's installed files. `$SELF` is a copy of it that lives as long as the child. */
  readonly files: string;
  /** It can only take grants away from the jail profile (C-08). */
  readonly manifest: ServerManifest;
  /** By environment name: exactly those that the manifest names. */
  readonly secrets: Secrets;
}

export interface LaunchedChild {
  readonly kind: ChildKind | "mcp-stdio";
  /** The host's end of the child's only socket; the child's identity (C-09). Null when its profile has no network. */
  readonly socket: Duplex | null;
  /** Resolves when the child is gone. `removed` is false if its directories or its cgroup are still there. */
  readonly exited: Promise<{ readonly removed: boolean }>;
  /**
   * Kills the child. Rejects with `launcher.kill_failed` if anything of it still runs after some seconds. On Windows
   * only hn-jail is seen to end, and Windows ends the child with it.
   */
  stop(): Promise<void>;
}

/** Its error output is dropped: it can hold user content (C-26). */
export interface LaunchedServer extends LaunchedChild {
  readonly stdin: Writable;
  /** Read it to its end: until all that the server wrote is taken, or it is stopped, `exited` can wait. */
  readonly stdout: Readable;
  /**
   * Runs `work` under the manifest's `call_timeout_s` and `cpu_s`. Over either, or if the CPU time cannot be read,
   * the server is killed and this rejects. The kernel counts per server, so calls that overlap each count
   * all the CPU time that it uses while they run. On Windows hostd cannot read that time and counts the most that it can
   * be: a server may use one processor, so a call is over after `cpu_s` seconds, also when it only waited.
   */
  call<T>(work: () => Promise<T>): Promise<T>;
}

/** What differs between children. */
interface Plan extends CommonOptions {
  readonly kind: LaunchedChild["kind"];
  /** Whether it has network, and so one socket to hostd (C-08, C-09). */
  readonly socket: boolean;
  readonly limits: Limits;
  /** Items of the request to hn-jail, which take grants away or name a secret. */
  readonly items: readonly string[];
  readonly secrets: Readonly<Record<string, string>>;
  readonly stdio: "ignore" | "pipe";
  /** What it has seen before hostd gives it anything. Nothing by default. */
  readonly marks?: Marks;
  /** Fills the child's own directory, and says what to run. */
  prepare(own: string): Promise<{ readonly exe: string; readonly args: readonly string[] }>;
}

interface Kind {
  readonly socket: boolean;
  readonly limits: Limits;
}
/** What each kind without a manifest gets. crates/engined/tests/jail.rs looks for the line of engined. */
const KINDS: ReadonlyMap<string, Kind> = new Map([
  ["agentd", { socket: true, limits: { memMb: 1024, pids: 256, cpus: 1 } }],
  ["engined", { socket: false, limits: { memMb: 1024, pids: 64, cpus: 1 } }],
]);
function kindOf(kind: string): Kind {
  const allowed = KINDS.get(kind);
  if (allowed === undefined) {
    throw new LaunchError("launcher.unknown_child", "this kind of child has no jail profile");
  }
  return allowed;
}
const NO_LIMITS = "hostd has no cgroup of its own in which it can limit a child";
const NO_DIRECTORIES = "the child's directories are missing, unsafe or could not be made";
/** On Windows a pipe. Only an overlapped one can be read and written at the same time. */
const SOCKET = IS_WINDOWS ? "overlapped" : "pipe";
const STARTED = '{"status":"started"}\n';
const REFUSED = /^\{"status":"refused","code":"([a-z-]{1,40})","reason":"([^"\\\n]*)"\}\n$/;
const LONGEST_STATUS = 4096;
/** Threads and processes that bubblewrap and hn-jail need beside a server, whose limit is about itself. */
const JAIL_PIDS = 5;
const SERVER_CPUS = 1;
const CALL_POLL_MS = 100;

export async function launch(options: LaunchOptions): Promise<LaunchedChild> {
  const { kind } = options;
  const exe = programPath(options.exe);
  const allowed = kindOf(kind);
  requireAbsolute(options.jail, exe);
  const prepare = async () => ({ exe, args: [] });
  const nothing = { items: [], secrets: {}, stdio: "ignore" } as const;
  return (await startChild({ ...options, ...allowed, ...nothing, prepare })).launched;
}

/** Starts a stdio MCP server with no more than its manifest and its jail profile both allow (C-08). */
export async function launchServer(options: ServerOptions): Promise<LaunchedServer> {
  const { manifest, args, dataDir } = options;
  const exe = programPath(options.exe);
  const items = attempt("launcher.exceeds_profile", "the manifest asks for too much", () =>
    narrowing(manifest),
  );
  requireAbsolute(options.jail, exe.startsWith("$SELF/") ? options.jail : exe);
  const secrets = attempt("launcher.secrets_mismatch", "not the secrets the manifest names", () =>
    carriedSecrets(manifest, options.secrets),
  );
  const unsafe = "the server's files are missing, unsafe or could not be copied";
  const files = attempt("launcher.unsafe_directory", unsafe, () =>
    checkedFiles(options.files, dataDir),
  );
  const { mem_mb, pids } = manifest.limits;
  const { launched, child, running } = await startChild({
    ...options,
    kind: "mcp-stdio",
    socket: manifest.network.allow.length > 0,
    limits: { memMb: mem_mb, pids: IS_WINDOWS ? pids : pids + JAIL_PIDS, cpus: SERVER_CPUS },
    items: [...items, ...manifest.secrets.map(({ env }) => `secret:${env}`)],
    secrets,
    stdio: "pipe",
    // It is not hostd's, and has what its service gives it: as private as what it may receive, as in its answers.
    marks: { mark: clearanceOf(manifest), untrusted: true },
    prepare: async (own) => {
      try {
        // Links stay as they are: in the jail, one that leads out of $SELF leads nowhere.
        await promises.cp(files, own, { recursive: true, verbatimSymlinks: true });
        // While only hostd can reach them. See `removeDirectory`.
        if (IS_WINDOWS) openDirectories(own);
        return { exe: resolveExe(exe, own), args: args.map((arg) => resolveSelf(arg, own)) };
      } catch {
        throw new LaunchError("launcher.unsafe_directory", unsafe);
      }
    },
  });
  return {
    ...launched,
    stdin: child.stdin as Writable,
    stdout: child.stdout as Readable,
    call: (work) => limitedCall(running, manifest.limits, work),
  };
}

/** The most private class that the server may receive. */
const clearanceOf = ({ data_in }: ServerManifest): DataClass =>
  DataClass.options.find((dataClass) => data_in?.includes(dataClass)) ?? "local_only";

/** Well above the slowest request, which took 13 seconds. engined's own limit counts steps, not time. */
const ENGINE_MS = 60_000;
/** More than the largest result with ids of a few characters. */
const ENGINE_BYTES = 256 * 1024;

/**
 * Runs engined for one request, and resolves with all that it wrote. That can be nothing or a part: the caller checks
 * it. engined is gone when this settles, unless it rejects with `launcher.kill_failed`.
 */
export async function runEngined(options: EngineOptions, request: string): Promise<string> {
  const { jail, signal, limits = {} } = options;
  const exe = programPath(options.exe);
  const { callMs = ENGINE_MS, maxBytes = ENGINE_BYTES } = limits;
  const aborted = () => new LaunchError("launcher.aborted", "hostd does not need the answer now");
  if (signal?.aborted) throw aborted();
  requireAbsolute(jail, exe);
  const { launched, child } = await startChild({
    ...options,
    kind: "engined",
    ...kindOf("engined"),
    items: [],
    secrets: {},
    stdio: "pipe",
    prepare: async () => ({ exe, args: [] }),
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort = () => {};
  const over = new Promise<never>((_, reject) => {
    const late = new LaunchError("launcher.call_timeout", `no answer within ${callMs} ms`);
    timer = setTimeout(() => reject(late), callMs);
    onAbort = () => reject(aborted());
    signal?.addEventListener("abort", onAbort);
    if (signal?.aborted) onAbort();
  });
  try {
    const answer = readAll(child.stdout as Readable, maxBytes);
    child.stdin?.end(request);
    return await Promise.race([answer, over]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
    await launched.stop();
  }
}

function readAll(from: Readable, maxBytes: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    from.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size <= maxBytes) return void chunks.push(chunk);
      from.destroy();
      reject(new LaunchError("launcher.output_too_large", `more than ${maxBytes} bytes`));
    });
    from.once("close", () => resolve(Buffer.concat(chunks).toString()));
    from.once("end", () => resolve(Buffer.concat(chunks).toString()));
  });
}

function requireAbsolute(...paths: string[]): void {
  if (paths.every(isAbsolute)) return;
  // A bare name would let the search path choose the sandbox (C-06).
  throw new LaunchError("launcher.relative_path", "hn-jail and the child need absolute paths");
}

async function startChild(plan: Plan) {
  const { kind, dataDir, timeoutMs = 10_000, stdio } = plan;
  const jail = programPath(plan.jail);
  await clearedLeftovers(dataDir);
  const parent = IS_WINDOWS
    ? null
    : attempt("launcher.no_limits", NO_LIMITS, () => plan.cgroup ?? ownCgroup());
  const places = attempt("launcher.unsafe_directory", NO_DIRECTORIES, () =>
    newPlaces(dataDir, parent),
  );
  let child: ChildProcess;
  let leave: (() => void) | undefined;
  try {
    const { own, tmp } = attempt("launcher.unsafe_directory", NO_DIRECTORIES, () =>
      makeDirectories(places),
    );
    const { exe, args } = await plan.prepare(own);
    const join = attempt("launcher.no_limits", NO_LIMITS, () => {
      if (parent === null || places.group === null) return undefined;
      makeCgroup(parent, places.group, plan.limits);
      return openSync(`${places.group}/cgroup.procs`, "w");
    });
    try {
      const items = [...(IS_WINDOWS ? limitItems(plan.limits) : []), ...plan.items];
      const request = [kind, realName(exe), own, tmp, places.home, ...items, "--", ...args];
      leave = childrenUp?.enter(plan.marks);
      child = spawn(jail, ["run", ...request], {
        cwd: "/",
        // A process group of its own: until hn-jail has joined the cgroup, this is how to kill it. On Windows it
        // keeps hn-jail out of Bun's own job, which would end it together with hostd, before it can clean up.
        detached: true,
        env: { ...pick(["LANG", "TZ"]), ...plan.secrets },
        // Bun's "pipe" is a socket. A child may have no socket but its own, so hn-jail gives it real pipes (C-09).
        stdio: [stdio, stdio, "ignore", "pipe", plan.socket ? SOCKET : "ignore", join ?? "ignore"],
      });
    } catch {
      throw new LaunchError("launcher.no_status", "hn-jail could not be started");
    } finally {
      if (join !== undefined) closeSync(join);
    }
  } catch (error) {
    await clear(places, leave === undefined ? 0 : 1);
    leave?.();
    throw error;
  }
  const socket = plan.socket ? ((child.stdio[4] ?? null) as Duplex | null) : null;
  let ended = false;
  const kill = () => {
    // After the exit the pid is free, and may by now name a process of somebody else.
    if (!ended) killGroup(child.pid);
    if (places.group !== null) killCgroup(places.group);
    socket?.destroy();
    child.stdin?.destroy();
  };
  // Without a listener, a write to a child that is gone would end hostd.
  socket?.on("error", kill);
  // A server may close its input and still answer, so that alone does not end it.
  child.stdin?.on("error", () => {});
  child.stdout?.on("error", kill);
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
  const cleared = exit.then(async () => {
    const result = await clear(places, 1);
    // What it has left behind another child could still read.
    if (result.removed) leave?.();
    return result;
  });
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
  const exited = cleared.then(({ removed }) => ({ removed }));
  const running = { group: places.group, exit, hasEnded: () => ended, stop };
  return { launched: { kind, socket, exited, stop }, child, running };
}

interface Running {
  readonly group: string | null;
  readonly exit: Promise<void>;
  hasEnded(): boolean;
  stop(): Promise<void>;
}

async function limitedCall<T>(
  { group, exit, hasEnded, stop }: Running,
  limits: ServerManifest["limits"],
  work: () => Promise<T>,
): Promise<T> {
  const used = () => (group === null ? performance.now() * 1000 * SERVER_CPUS : cpuTime(group));
  const [start, usedBefore] = [performance.now(), used()];
  // Not `>`: a count that cannot be read is NaN, and must not pass (C-07).
  const exceeded = (): LaunchErrorCode | undefined => {
    if (hasEnded()) return "launcher.exited";
    const inTime = performance.now() - start <= limits.call_timeout_s * 1000;
    if (!inTime) return "launcher.call_timeout";
    if (!(used() - usedBefore <= limits.cpu_s * 1_000_000)) return "launcher.call_cpu";
    return undefined;
  };
  let timer: ReturnType<typeof setInterval> | undefined;
  const over = new Promise<LaunchErrorCode>((resolve) => {
    timer = setInterval(() => {
      const code = exceeded();
      if (code !== undefined) resolve(code);
    }, CALL_POLL_MS);
  });
  try {
    const gone = exit.then((): LaunchErrorCode => "launcher.exited");
    // Checked before and after the work too: a short call can end before the first tick.
    const done = async () => exceeded() ?? { value: await work() };
    const first = await Promise.race([gone, over, done()]);
    const code = typeof first === "object" ? exceeded() : first;
    if (typeof first === "object" && code === undefined) return first.value;
    if (code !== "launcher.exited") await stop();
    throw new LaunchError(code ?? "launcher.exited", "the server is gone, and the call with it");
  } finally {
    clearInterval(timer);
  }
}

const cleanups = new Map<string, ReturnType<typeof clearLeftovers>>();

const ANYTHING: Marks = { mark: "local_only", untrusted: true };
/** The data directories where something of an earlier hostd could not be removed. */
const stained = new Set<string>();

/** Before the first child of each data directory, and again until nothing of an earlier hostd runs. */
async function clearedLeftovers(dataDir: string): Promise<void> {
  const cleanup = cleanups.get(dataDir) ?? clearLeftovers(dataDir);
  cleanups.set(dataDir, cleanup);
  const { empty, removed } = await cleanup;
  if (empty) {
    // What stays can hold anything that an earlier child has seen, and a new one could still read it.
    if (!removed && !stained.has(dataDir)) childrenUp?.enter(ANYTHING);
    if (!removed) stained.add(dataDir);
    return;
  }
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
    // Windows has no groups. There the end of hn-jail ends the child.
    process.kill(IS_WINDOWS ? pid : -pid, "SIGKILL");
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
