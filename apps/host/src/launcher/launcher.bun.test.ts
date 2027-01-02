import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import nodeFs, * as fs from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { Duplex } from "node:stream";
import { redact } from "@hn/log";
import * as launcher from "./index";
import {
  type ChildKind,
  LaunchError,
  type LaunchedChild,
  type LaunchedServer,
  type LaunchOptions,
  launch,
  type ServerOptions,
} from "./index";

/** What the fake hn-jail writes down about the way it was started. */
interface Seen {
  pid: number;
  argv: string[];
  env: Record<string, string>;
  fds: Record<string, { file: string; devNull: boolean }>;
  socketNames?: string[];
  helper?: number;
  /** The group whose cgroup.procs is descriptor 5, with its other files as they were at the start. */
  group: { dir: string; files: Record<string, string> } | null;
}

const ENV = ["LANG", "TZ", "TMPDIR", "HN_SYNTHETIC_TOKEN", "BUN_OPTIONS", "BUN_BE_BUN"] as const;
const saved = ENV.map((name) => [name, process.env[name]] as const);
let root = "";
let dataDir = "";
let temp = ""; // TMPDIR. Its name starts with dataDir's, which is not an overlap.
let exe = "";
let cgroup = ""; // a plain directory: the group files are ordinary files, and cgroup.kill does nothing
let statfs = spyOn(nodeFs, "statfsSync");
const fakes: (() => Seen | undefined)[] = [];
const children: LaunchedChild[] = [];

/** A stand-in for hn-jail: records how it was called to `<jail>.seen`, then runs `body`. */
function fake(body: string, name = "jail") {
  const jail = join(root, name);
  fs.writeFileSync(
    jail,
    `#!${Bun.which("python3")}
import glob, json, os, signal, socket, stat, sys, time
null = os.stat("/dev/null").st_rdev
def descriptors():
    found = {}
    for n in range(256):
        try: s = os.fstat(n)
        except OSError: continue
        found[n] = {"file": f"{s.st_dev}:{s.st_ino}", "devNull": stat.S_ISCHR(s.st_mode) and s.st_rdev == null}
    return found
def environment():
    if os.path.exists("/proc/self/environ"):
        with open("/proc/self/environ") as f: return dict(e.split("=", 1) for e in f.read().split("\\0") if e)
    return {k: v for k, v in os.environ.items() if k != "__CF_USER_TEXT_ENCODING"}
seen = {"pid": os.getpid(), "fds": descriptors(), "argv": sys.argv[1:], "env": environment()}
def record(**more):
    seen.update(more)
    with open(__file__ + ".tmp", "w") as f: json.dump(seen, f)
    os.replace(__file__ + ".tmp", __file__ + ".seen")
STARTED = b'{"status":"started"}\\n'
def report(line=STARTED):
    os.write(3, line)
    os.close(3)
def group():
    for d in glob.glob(${JSON.stringify(cgroup)} + "/hn-*"):
        try: ours = os.fstat(5).st_ino == os.stat(d + "/cgroup.procs").st_ino
        except OSError: continue
        if ours: return {"dir": d, "files": {f: open(d + "/" + f).read().strip() for f in os.listdir(d) if f != "cgroup.procs"}}
seen["group"] = group()
if seen["group"]:
    os.write(5, b"0")
    os.close(5)
def occupied():  # what the kernel would say of a group with a process that does not die
    if seen["group"]:
        with open(seen["group"]["dir"] + "/cgroup.events", "w") as f: f.write("populated 1\\n")
record()
${body}
`,
    { mode: 0o755 },
  );
  const seen = (): Seen | undefined =>
    fs.existsSync(`${jail}.seen`) ? JSON.parse(fs.readFileSync(`${jail}.seen`, "utf8")) : undefined;
  fakes.push(seen);
  return { jail, seen };
}
const HANG = "time.sleep(600)";
const STARTS = `report()\n${HANG}`;

async function start(jail: string, over: Partial<LaunchOptions> = {}) {
  const options = { kind: "agentd", jail, exe, dataDir, cgroup, timeoutMs: 5000, ...over } as const;
  const child = await launch(options);
  children.push(child);
  return child;
}
async function failure(run: Promise<unknown>, code: string) {
  const error = await run.then(
    () => "launched",
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(LaunchError);
  expect((error as LaunchError).code as string).toBe(code);
  return error as LaunchError;
}
/** A killed process that nobody has reaped yet counts as gone. */
function alive(pid: number) {
  // 0 would be this process group: the fake has recorded no pid.
  if (pid <= 0) throw new Error("no pid");
  try {
    process.kill(pid, 0);
    // One read, without a look first: it can be reaped at any moment, and the file goes with it.
    return (
      process.platform !== "linux" || !/ Z /.test(fs.readFileSync(`/proc/${pid}/stat`, "utf8"))
    );
  } catch (error) {
    if (["ENOENT", "ESRCH"].includes((error as NodeJS.ErrnoException).code ?? "")) return false;
    throw error;
  }
}
async function until(done: () => boolean) {
  for (let i = 0; i < 300 && !done(); i++) await Bun.sleep(10);
  expect(done()).toBe(true);
}
/** $SELF and $TMP as the fake was given them. */
const dirsOf = (seen: Seen | undefined) => [seen?.argv[3] ?? "", seen?.argv[4] ?? ""] as const;
/** Field 22 of /proc/<pid>/stat, or "null" where there is no /proc. */
function startTime() {
  const stat = "/proc/self/stat";
  if (!fs.existsSync(stat)) return "null";
  return fs.readFileSync(stat, "utf8").split(") ").at(-1)?.split(" ")[19] ?? "";
}
const recordOf = (data: string, name: string) => join(data, "children", name);
/** What a hostd that is gone left in `data`: a record, and the directory it names. */
function leftover(data: string, name: string, owner: unknown, target = join(temp, name)) {
  const group = join(cgroup, name);
  if (!fs.existsSync(target)) fs.mkdirSync(target);
  fs.mkdirSync(join(data, "children"), { recursive: true });
  fs.writeFileSync(recordOf(data, name), JSON.stringify({ root: target, group, owner }));
  return { root: target, group, record: recordOf(data, name) };
}
/** This process as the launcher writes it into a record, and the pid of one that has ended. */
async function owners() {
  const { jail, seen } = fake(STARTS, "owner");
  await start(jail);
  const file = recordOf(dataDir, basename(seen()?.group?.dir ?? "none"));
  expect(fs.existsSync(file)).toBe(true); // the launcher wrote its record
  const { owner } = JSON.parse(fs.readFileSync(file, "utf8"));
  const ended = Bun.spawn(["true"]);
  await ended.exited;
  return { live: owner, dead: { ...owner, pid: ended.pid } };
}
function denyKill() {
  return spyOn(process, "kill").mockImplementation(() => {
    throw Object.assign(new Error("synthetic"), { code: "EPERM" });
  });
}
function read(socket: Duplex | null) {
  let text = "";
  socket?.on("data", (chunk) => {
    text += String(chunk);
  });
  return () => text;
}

// Windows has neither the extra descriptors the launcher passes nor an hn-jail backend.
describe.skipIf(process.platform === "win32")("launcher", () => {
  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "hn-launcher-")));
    dataDir = join(root, "data");
    temp = join(root, "data-tmp");
    exe = join(root, "child");
    fs.mkdirSync(dataDir);
    fs.mkdirSync(temp);
    cgroup = join(root, "cgroup");
    fs.mkdirSync(cgroup);
    statfs = spyOn(nodeFs, "statfsSync");
    statfs.mockReturnValue({ type: 0x63677270 } as unknown as fs.StatsFs); // "it is a cgroup v2"
    fs.writeFileSync(exe, "", { mode: 0o755 });
    process.env.TMPDIR = temp;
  });
  afterEach(async () => {
    statfs.mockRestore();
    await Promise.allSettled(children.splice(0).map((child) => child.stop()));
    for (const seen of fakes.splice(0)) {
      for (const pid of [seen()?.pid, seen()?.helper]) {
        if (pid && alive(pid)) process.kill(pid, "SIGKILL");
      }
    }
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    fs.rmSync(root, { recursive: true, force: true });
  });

  test("C-06 launcher refuses a spawn without a jail profile", async () => {
    const { jail, seen } = fake(STARTS);
    for (const kind of ["mcp-stdio", "constructor", "__proto__", "toString"]) {
      await failure(start(jail, { kind: kind as ChildKind }), "launcher.unknown_child");
    }
    expect(seen()).toBeUndefined();
    expect(fs.readdirSync(temp)).toEqual([]);
  });

  test("C-06 a child is started as `run` with its profile and no arguments of its own", async () => {
    for (const kind of ["agentd", "engined"] as const) {
      const { jail, seen } = fake(STARTS, kind);
      expect((await start(jail, { kind })).kind).toBe(kind);
      const [own, tmp] = dirsOf(seen());
      expect(seen()?.argv).toEqual(["run", kind, exe, own, tmp, fs.realpathSync(homedir()), "--"]);
    }
  });

  test.each([
    ["no line", "sys.exit(0)"],
    ["an unknown line", `report(b'{"status":"ready"}\\n')`],
    ["a partial line", `report(b'{"status":"started"}')`],
    ["more after started", `os.write(3, STARTED)\ntime.sleep(0.2)\nreport(b"more\\n")\n${HANG}`],
    ["an endless line", `os.write(3, b"x" * (1 << 20))\n${HANG}`],
  ])("C-07 %s is not a started child", async (_name, body) => {
    const { jail, seen } = fake(body);
    await failure(start(jail), "launcher.no_status");
    expect(alive(seen()?.pid ?? 0)).toBe(false);
    expect(fs.readdirSync(temp)).toEqual([]);
  });

  test("C-07 C-26 a refusal carries hn-jail's code and keeps its reason out of the message", async () => {
    const line = `b'{"status":"refused","code":"userns-blocked","reason":"synthetic"}\\n'`;
    const { jail } = fake(`report(${line})\nsys.exit(70)`);
    const error = await failure(start(jail), "launcher.refused");
    expect(error.jailCode).toBe("userns-blocked");
    expect(fs.readdirSync(temp)).toEqual([]);
    // C-26: a reason can hold a path, and so a user name. Messages get logged; the field does not.
    expect(error.jailReason).toBe("synthetic");
    expect(error.message).not.toContain("synthetic");
  });

  test("C-06 a relative path is refused, so no lookup chooses the sandbox", async () => {
    const { jail, seen } = fake(STARTS);
    await failure(start("jail"), "launcher.relative_path");
    await failure(start(jail, { exe: "child" }), "launcher.relative_path");
    expect(seen()).toBeUndefined();
    expect(fs.readdirSync(temp)).toEqual([]);
  });

  test("C-07 a path that cannot be passed on leaves nothing behind", async () => {
    await failure(start(`${root}/a\0b`), "launcher.no_status");
    expect(fs.readdirSync(temp)).toEqual([]);
  });

  test("C-06 stop() after the exit signals nobody: the pid may belong to another process", async () => {
    const child = await start(fake("report()").jail);
    await child.exited;
    const kill = spyOn(process, "kill");
    try {
      await child.stop();
      expect(kill).not.toHaveBeenCalled();
    } finally {
      kill.mockRestore();
    }
  });

  test("C-07 exit code 70 after a started line is not a refusal", async () => {
    const child = await start(fake("report()\nsys.exit(70)").jail);
    await child.exited;
    expect(fs.readdirSync(temp)).toEqual([]);
  });

  test("C-07 a missing hn-jail binary is a failed launch", async () => {
    await failure(start(join(root, "no-such-jail")), "launcher.no_status");
    expect(fs.readdirSync(temp)).toEqual([]);
  });

  test("C-07 a jail that never reports is killed after timeoutMs", async () => {
    const { jail, seen } = fake(`signal.signal(signal.SIGTERM, signal.SIG_IGN)\nrecord()\n${HANG}`);
    await failure(start(jail, { timeoutMs: 1500 }), "launcher.timeout");
    expect(seen()).toBeDefined();
    expect(alive(seen()?.pid ?? 0)).toBe(false);
    for (const dir of dirsOf(seen())) expect(fs.existsSync(dirname(dir))).toBe(false);
    expect(fs.readdirSync(temp)).toEqual([]);
  }, 15_000);

  test("C-09 identity ignores message fields: each child's bytes arrive only on its own socket", async () => {
    const [a, b] = await Promise.all(
      (["a", "b"] as const).map(async (name) => {
        const claim = `{"child":"${name === "a" ? "b" : "a"}"}\n`;
        const body = `report()\nos.write(4, ${JSON.stringify(claim)}.encode())\nos.write(4, b"echo:" + os.read(4, 100))\n${HANG}`;
        const { socket } = await start(fake(body, name).jail);
        return { name, claim, socket, text: read(socket) };
      }),
    );
    for (const child of [a, b]) {
      if (!child) throw new Error("two children");
      await until(() => child.text().includes(child.claim));
      child.socket?.write(`to-${child.name}\n`);
      await until(() => child.text().includes(`echo:to-${child.name}\n`));
    }
    expect(a?.text()).toBe(`${a?.claim}echo:to-a\n`);
    expect(b?.text()).toBe(`${b?.claim}echo:to-b\n`);
  });

  test("C-09 the socket has no path and nothing is created for it on disk", async () => {
    const { jail, seen } = fake(`s = socket.socket(fileno=os.dup(4))
assert s.family == socket.AF_UNIX
record(socketNames=[s.getsockname(), s.getpeername()])
${STARTS}`);
    const child = await start(jail);
    expect(child.socket).not.toBeNull();
    expect(seen()?.socketNames).toEqual(["", ""]);
    const [own, tmp] = dirsOf(seen());
    const made = fs.readdirSync(temp, { recursive: true }).map((f) => join(temp, String(f)));
    expect(made.sort()).toEqual([dirname(own), own, tmp]);
  });

  test("C-08 a child without network gets no descriptor 4 and a null socket", async () => {
    const { jail, seen } = fake(STARTS);
    const child = await start(jail, { kind: "engined" });
    expect(child.socket).toBeNull();
    expect(Object.keys(seen()?.fds ?? {})).toContain("3");
    expect(Object.keys(seen()?.fds ?? {})).toContain("5");
    expect(Object.keys(seen()?.fds ?? {})).not.toContain("4");
  });

  test("C-01 C-06 only LANG and TZ reach the jail, no variable of Bun", async () => {
    Object.assign(process.env, { LANG: "C.UTF-8", TZ: "UTC", HN_SYNTHETIC_TOKEN: "zz-synthetic" });
    Object.assign(process.env, { BUN_OPTIONS: "--smol", BUN_BE_BUN: "1" });
    const { jail, seen } = fake(STARTS);
    await start(jail);
    expect(seen()?.env).toEqual({ LANG: "C.UTF-8", TZ: "UTC" });
  });

  test("C-03 the child's stdio is /dev/null and it holds no file the host has open", async () => {
    const open = fs.openSync(join(root, "host-file"), "w");
    try {
      const { jail, seen } = fake(STARTS);
      await start(jail);
      const fds = seen()?.fds ?? {};
      expect([fds["0"], fds["1"], fds["2"]].map((fd) => fd?.devNull)).toEqual([true, true, true]);
      const { dev, ino } = fs.fstatSync(open);
      expect(Object.values(fds).map((fd) => fd.file)).not.toContain(`${dev}:${ino}`);
    } finally {
      fs.closeSync(open);
    }
  });

  test("C-08 $SELF and $TMP are fresh, private, resolved and outside dataDir", async () => {
    fs.symlinkSync(temp, join(root, "link"));
    process.env.TMPDIR = join(root, "link");
    const parents: string[] = [];
    for (const name of ["first", "second"]) {
      const { jail, seen } = fake(STARTS, name);
      await start(jail);
      const [own, tmp] = dirsOf(seen());
      const parent = dirname(own);
      expect([own, tmp]).toEqual([join(parent, "self"), join(parent, "tmp")]);
      expect(dirname(parent)).toBe(temp); // the real path, not the symlink: hn-jail takes no other
      expect(fs.statSync(parent).mode & 0o777).toBe(0o700);
      for (const dir of [own, tmp]) expect(fs.readdirSync(dir)).toEqual([]);
      parents.push(parent);
    }
    expect(parents[0]).not.toBe(parents[1]);
  });

  test("C-08 a temp dir that overlaps dataDir refuses the launch and leaves nothing", async () => {
    const { jail, seen } = fake(STARTS);
    fs.symlinkSync(root, join(root, "alias")); // contains TMPDIR only once resolved
    await failure(start(jail, { dataDir: join(root, "alias") }), "launcher.unsafe_directory");
    expect(fs.readdirSync(temp)).toEqual([]);
    process.env.TMPDIR = join(dataDir, "tmp");
    fs.mkdirSync(process.env.TMPDIR);
    await failure(start(jail), "launcher.unsafe_directory");
    expect(fs.readdirSync(process.env.TMPDIR)).toEqual([]);
    expect(seen()).toBeUndefined();
  });

  test("C-08 stop() ends the child and its helpers and removes its directories, following no link", async () => {
    const victim = join(root, "victim");
    fs.mkdirSync(victim);
    fs.writeFileSync(join(victim, "keep"), "keep");
    const { jail, seen } = fake(`helper = os.fork()
if helper == 0:
    os.close(3)
    ${HANG}
record(helper=helper)
os.symlink(${JSON.stringify(victim)}, os.path.join(sys.argv[5], "dir"))
os.symlink(${JSON.stringify(join(victim, "keep"))}, os.path.join(sys.argv[5], "file"))
${STARTS}`);
    const child = await start(jail);
    const { pid = 0, helper = 0 } = seen() ?? {};
    expect([alive(pid), alive(helper)]).toEqual([true, true]);
    await child.stop();
    await child.exited;
    expect(fs.readFileSync(join(seen()?.group?.dir ?? "", "cgroup.kill"), "utf8")).toBe("1");
    await until(() => !alive(pid) && !alive(helper));
    expect(fs.readdirSync(temp)).toEqual([]);
    expect(fs.readFileSync(join(victim, "keep"), "utf8")).toBe("keep");
  });

  test.each([
    ["agentd", "256"],
    ["engined", "64"],
  ] as const)(
    "C-08 %s gets its group, limits and record before the jail starts",
    async (kind, pids) => {
      const { jail, seen } = fake(STARTS);
      await start(jail, { kind });
      const dir = seen()?.group?.dir ?? "";
      const name = basename(dir);
      expect(name).toMatch(/^hn-[0-9a-f]+$/);
      expect(seen()?.group?.files).toEqual({
        "memory.max": String(1024 * 1024 * 1024),
        "memory.swap.max": "0",
        "memory.oom.group": "1",
        "pids.max": pids,
        "cpu.max": "100000 100000",
      });
      expect(fs.readFileSync(join(dir, "cgroup.procs"), "utf8")).toBe("0"); // written through 5
      const enabled = fs.readFileSync(join(cgroup, "cgroup.subtree_control"), "utf8");
      expect(enabled.trim().split(" ").sort()).toEqual(["+cpu", "+memory", "+pids"]);
      const record = JSON.parse(fs.readFileSync(recordOf(dataDir, name), "utf8"));
      expect(record).toMatchObject({ root: join(temp, name), group: join(cgroup, name) });
      expect(record.owner.pid).toBe(process.pid);
      expect(String(record.owner.start)).toBe(startTime());
      expect(dirsOf(seen())[0]).toBe(join(temp, name, "self"));
    },
  );

  test.each([
    ["the cgroup is an ordinary directory", () => statfs.mockRestore()],
    ["the cgroup directory is missing", () => fs.rmdirSync(cgroup)],
    ["controllers cannot be enabled", () => fs.mkdirSync(join(cgroup, "cgroup.subtree_control"))],
  ])("C-07 nothing is started when %s", async (_name, spoil) => {
    spoil();
    const { jail, seen } = fake(STARTS);
    await failure(start(jail), "launcher.no_limits");
    expect(seen()).toBeUndefined();
    expect(fs.readdirSync(temp)).toEqual([]);
    const records = join(dataDir, "children");
    expect(fs.existsSync(records) ? fs.readdirSync(records) : []).toEqual([]);
  });

  test("C-07 a timed out launch that cannot kill says so instead of hanging", async () => {
    const { jail, seen } = fake(`occupied()\n${HANG}`);
    const kill = denyKill();
    try {
      const late = Bun.sleep(9000).then(() => Promise.reject(new Error("the launch hangs")));
      const run = Promise.race([start(jail, { timeoutMs: 1000 }), late]);
      await failure(run, "launcher.kill_failed");
      expect(seen()?.group).toBeTruthy();
    } finally {
      kill.mockRestore();
    }
  }, 15_000);

  test("C-06 stop() rejects while the child cannot be killed", async () => {
    const { jail, seen } = fake(`occupied()\n${STARTS}`);
    const child = await start(jail);
    const kill = denyKill();
    try {
      await failure(Promise.resolve(child.stop()), "launcher.kill_failed");
    } finally {
      kill.mockRestore();
      fs.rmSync(join(seen()?.group?.dir ?? cgroup, "cgroup.events"), { force: true });
    }
  }, 15_000);

  test("C-06 the first launch clears up after a hostd that is gone, not after a live one", async () => {
    const { live, dead } = await owners();
    const data = join(root, "swept");
    const crashed = leftover(data, "hn-0a", dead);
    fs.mkdirSync(crashed.group);
    const rebooted = leftover(data, "hn-0b", dead); // its group no longer exists
    const reused = leftover(data, "hn-0c", { ...live, start: `${live.start}1` }); // same pid, later
    const running = leftover(data, "hn-0d", live);
    fs.mkdirSync(running.group);
    await start(fake(STARTS).jail, { dataDir: data });
    expect(fs.readFileSync(join(crashed.group, "cgroup.kill"), "utf8")).toBe("1");
    expect(fs.existsSync(crashed.root)).toBe(false);
    expect([rebooted.root, rebooted.record].filter(fs.existsSync)).toEqual([]);
    if (startTime() !== "null") expect(fs.existsSync(reused.root)).toBe(false);
    expect([running.root, running.record].filter(fs.existsSync)).toHaveLength(2);
    expect(fs.readdirSync(running.group)).toEqual([]);
  });

  test("C-06 nothing is launched while a child of a hostd that is gone still runs", async () => {
    const { dead } = await owners();
    const data = join(root, "swept");
    const stuck = leftover(data, "hn-0a", dead);
    fs.mkdirSync(stuck.group);
    const events = join(stuck.group, "cgroup.events");
    fs.writeFileSync(events, "populated 1\n");
    const { jail, seen } = fake(STARTS);
    await failure(start(jail, { dataDir: data }), "launcher.kill_failed");
    expect(seen()).toBeUndefined();
    expect([stuck.root, stuck.record].filter(fs.existsSync)).toHaveLength(2);
    fs.rmSync(stuck.group, { recursive: true });
    await start(jail, { dataDir: data }); // it looks again
    expect([stuck.root, stuck.record].filter(fs.existsSync)).toEqual([]);
  }, 15_000);

  test("C-06 a leftover that cannot be looked at stops no launch and keeps its record", async () => {
    const { dead } = await owners();
    const data = join(root, "swept");
    fs.symlinkSync("loop", join(root, "loop")); // looking behind it fails with ELOOP
    const record = recordOf(data, "hn-0a");
    fs.mkdirSync(dirname(record), { recursive: true });
    const paths = { root: join(root, "loop", "hn-0a"), group: join(cgroup, "hn-0a") };
    fs.writeFileSync(record, JSON.stringify({ ...paths, owner: dead }));
    await start(fake(STARTS).jail, { dataDir: data });
    expect(fs.existsSync(record)).toBe(true);
  });

  test.each(["broken JSON", "a symlinked root", "a root elsewhere"])(
    "C-08 a record with %s deletes nothing else and does not stop the sweep",
    async (kind) => {
      const { dead } = await owners();
      const data = join(root, "swept");
      const victim = join(root, "victim");
      fs.mkdirSync(victim);
      fs.writeFileSync(join(victim, "keep"), "keep");
      const good = leftover(data, "hn-0b", dead);
      if (kind === "broken JSON") {
        fs.writeFileSync(recordOf(data, "hn-0a"), "{not json");
        fs.writeFileSync(recordOf(data, "hn-0c"), '{"root":5,"owner":null}');
      } else if (kind === "a symlinked root") {
        fs.symlinkSync(victim, join(temp, "hn-0a"));
        leftover(data, "hn-0a", dead, join(temp, "hn-0a"));
      } else {
        leftover(data, "hn-0a", dead, victim);
      }
      await start(fake(STARTS).jail, { dataDir: data });
      expect(fs.existsSync(good.root)).toBe(false);
      expect(fs.readFileSync(join(victim, "keep"), "utf8")).toBe("keep");
      if (kind === "a symlinked root") {
        expect(fs.lstatSync(join(temp, "hn-0a")).isSymbolicLink()).toBe(true);
      }
    },
  );

  describe("engined, one request and one answer", () => {
    const CANARY = "zz-synthetic-canary";
    const READ_ALL = `data = b""
while chunk := os.read(0, 65536): data += chunk`;
    const run = (jail: string, request = "{}", over: object = {}) =>
      launcher.runEngined({ jail, exe, dataDir, cgroup, timeoutMs: 5000, ...over }, request);
    /** Without waiting: the call settles only when the child is gone. */
    function goneNow(seen: Seen | undefined) {
      expect(alive(seen?.pid ?? 0)).toBe(false);
      expect(fs.readdirSync(temp)).toEqual([]);
    }

    test("C-08 it gets the whole request, then its end, and all of its answer comes back", async () => {
      const { jail, seen } = fake(`report()
${READ_ALL}
os.write(2, b"synthetic stderr")
os.write(1, str(len(data)).encode() + b":" + data[:5] + b"x" * 200000)
${HANG.replace("600", "0.2")}`);
      const out = await run(jail, "abcde".repeat(400_000));
      expect(out).toBe(`2000000:abcde${"x".repeat(200_000)}`);
      const [own, tmp] = dirsOf(seen());
      const home = fs.realpathSync(homedir());
      expect(seen()?.argv).toEqual(["run", "engined", exe, own, tmp, home, "--"]);
      expect(Object.keys(seen()?.fds ?? {})).not.toContain("4");
      expect(seen()?.fds["2"]?.devNull).toBe(true);
      expect(seen()?.group?.files["pids.max"]).toBe("64");
      goneNow(seen());
    });

    test.each([
      ["says nothing", "report()", ""],
      ["says a part", `report()\nos.write(1, b'{"status":')\nsys.exit(1)`, '{"status":'],
    ])("C-07 an engined that dies and %s gives what it said", async (_name, body, out) => {
      const { jail, seen } = fake(body);
      expect(await run(jail)).toBe(out);
      goneNow(seen());
    });

    test.each([
      ["ends without reading", "report()\ntime.sleep(0.2)\nos.write(1, b'x')"],
      ["closes its input early", "report()\nos.close(0)\ntime.sleep(0.2)\nos.write(1, b'x')"],
    ])("C-06 an engined that %s does not take hostd down", async (_name, body) => {
      const { jail, seen } = fake(body);
      expect(await run(jail, "r".repeat(8 * 1024 * 1024))).toBe("x");
      goneNow(seen());
    });

    test.each([
      ["does not answer", `report()\n${READ_ALL}\n${HANG}`],
      ["does not read", STARTS],
      ["answers and stays", `report()\nos.write(1, b"{}")\n${HANG}`],
    ])(
      "C-08 an engined that %s is stopped after callMs",
      async (_name, body) => {
        const { jail, seen } = fake(body);
        const request = CANARY.repeat(100_000);
        const error = await failure(
          run(jail, request, { limits: { callMs: 700 } }),
          "launcher.call_timeout",
        );
        expect(error.message).not.toContain(CANARY);
        expect(error.message).not.toContain(root);
        goneNow(seen());
      },
      15_000,
    );

    test.each([
      ["more than maxBytes", 1001, { maxBytes: 1000 }],
      ["more than 256 KiB, the default", 256 * 1024 + 1, {}],
    ])("C-08 C-26 %s is refused and the child stopped", async (_name, bytes, limits) => {
      const { jail, seen } = fake(`report()\nos.write(1, b"z" * ${bytes})\n${HANG}`);
      const error = await failure(run(jail, "{}", { limits }), "launcher.output_too_large");
      expect(error.message).not.toContain("zzz");
      expect(error.message).not.toContain(root);
      goneNow(seen());
    });

    test("C-08 an answer of exactly maxBytes is taken", async () => {
      const { jail } = fake(`report()\nos.write(1, b"z" * 1000)`);
      expect(await run(jail, "{}", { limits: { maxBytes: 1000 } })).toBe("z".repeat(1000));
    });

    test("C-06 an abort stops the child, also one that came before", async () => {
      const { jail, seen } = fake(STARTS);
      const abort = new AbortController();
      const running = failure(run(jail, "{}", { signal: abort.signal }), "launcher.aborted");
      await until(() => seen() !== undefined);
      abort.abort();
      await running;
      goneNow(seen());
      const early = fake(STARTS, "early");
      await failure(run(early.jail, "{}", { signal: abort.signal }), "launcher.aborted");
      if (early.seen()) goneNow(early.seen());
      expect(fs.readdirSync(temp)).toEqual([]);
    });

    test("C-07 an engined that hn-jail refuses is a failed call", async () => {
      const line = `b'{"status":"refused","code":"userns-blocked","reason":"synthetic"}\\n'`;
      await failure(run(fake(`report(${line})`).jail), "launcher.refused");
      expect(fs.readdirSync(temp)).toEqual([]);
    });
  });

  describe("stdio MCP servers", () => {
    const TOKEN = "synthetic-notes-token";
    const MANIFEST: ServerOptions["manifest"] = {
      kind: "mcp-stdio",
      sandbox: "os",
      data_in: ["shareable"],
      fs: { read: ["$SELF", "$TMP"], write: ["$TMP"] },
      network: { allow: ["api.notes.example.test:443"] },
      secrets: [],
      limits: { mem_mb: 512, pids: 64, cpu_s: 30, call_timeout_s: 60 },
    };
    const SECRET = [{ env: "NOTES_TOKEN", vault: "notes/oauth" }];
    let files = "";

    beforeEach(() => {
      files = join(root, "files");
      fs.mkdirSync(join(files, "data"), { recursive: true });
      fs.writeFileSync(join(files, "server"), "", { mode: 0o755 });
      fs.writeFileSync(join(files, "data", "note"), "original");
    });

    const manifest = (over: Partial<ServerOptions["manifest"]>) => ({ ...MANIFEST, ...over });
    const limits = (over: Partial<ServerOptions["manifest"]["limits"]>) =>
      manifest({ limits: { ...MANIFEST.limits, ...over } });
    async function serve(jail: string, over: Partial<ServerOptions> = {}): Promise<LaunchedServer> {
      const child = await launcher.launchServer({
        jail,
        exe: "$SELF/server",
        args: [],
        files,
        manifest: MANIFEST,
        secrets: {},
        dataDir,
        cgroup,
        timeoutMs: 5000,
        ...over,
      });
      children.push(child);
      return child;
    }
    /** What hn-jail was told to take away or to add. */
    const items = (seen: Seen | undefined) =>
      seen?.argv.slice(6, seen.argv.indexOf("--")).sort() ?? [];
    function nothingLeft() {
      expect(fs.readdirSync(temp)).toEqual([]);
      const records = join(dataDir, "children");
      expect(fs.existsSync(records) ? fs.readdirSync(records) : []).toEqual([]);
    }
    /** The kernel's count of the group's CPU time, replaced as a whole so that no read sees half. */
    function used(seen: Seen | undefined, seconds: number) {
      const file = join(seen?.group?.dir ?? "no-group", "cpu.stat");
      fs.writeFileSync(`${file}.new`, `usage_usec ${seconds * 1_000_000}\n`);
      fs.renameSync(`${file}.new`, file);
    }
    const never = () => new Promise<never>(() => {});

    test("C-06 a server is started as `run mcp-stdio` with its own copy of its files as $SELF", async () => {
      const { jail, seen } = fake(STARTS);
      const args = ["$SELF", "$SELF/data", "--root=$SELF", "$SELFISH", "$TMP", "plain"];
      const child = await serve(jail, { args });
      expect(child.kind as string).toBe("mcp-stdio");
      expect(child.socket).not.toBeNull();
      expect(Object.keys(seen()?.fds ?? {})).toContain("4");
      const [own, tmp] = dirsOf(seen());
      const home = fs.realpathSync(homedir());
      const argv = seen()?.argv ?? [];
      expect(argv.slice(0, 6)).toEqual(["run", "mcp-stdio", `${own}/server`, own, tmp, home]);
      expect(items(seen())).toEqual([]);
      expect(argv.slice(argv.indexOf("--") + 1)).toEqual([own, `${own}/data`, ...args.slice(2)]);
      expect(dirname(dirname(own))).toBe(temp);
      expect(fs.statSync(`${own}/server`).mode & 0o111).not.toBe(0);
      expect(fs.readFileSync(join(own, "data", "note"), "utf8")).toBe("original");
      fs.writeFileSync(join(own, "data", "note"), "changed by the child");
      await child.stop();
      await child.exited;
      expect(fs.readFileSync(join(files, "data", "note"), "utf8")).toBe("original");
      expect(fs.readdirSync(temp)).toEqual([]);
    });

    test("C-08 a link among the server's files is copied as a link, and cannot choose the binary", async () => {
      const key = join(dataDir, "key");
      fs.writeFileSync(key, "synthetic key");
      fs.symlinkSync(key, join(files, "link"));
      const good = fake(STARTS, "good");
      await serve(good.jail);
      expect(fs.readlinkSync(join(dirsOf(good.seen())[0], "link"))).toBe(key);
      const bad = fake(STARTS, "bad");
      for (const target of ["$SELF/link", "$SELF/../self/../../server"]) {
        await failure(serve(bad.jail, { exe: target }), "launcher.unsafe_directory");
      }
      expect(bad.seen()).toBeUndefined();
    });

    test("C-06 a copy with a read-only directory is removed too", async () => {
      // For root nothing is read-only, so this can only fail as another user, as in CI.
      const data = join(files, "data");
      fs.chmodSync(data, 0o555);
      try {
        const child = await serve(fake(STARTS).jail);
        await child.stop();
        await child.exited;
        expect(fs.readdirSync(temp)).toEqual([]);
      } finally {
        fs.chmodSync(data, 0o755);
      }
    });

    test("C-07 a short call is refused too when the CPU count cannot be read", async () => {
      const { jail, seen } = fake(STARTS);
      const child = await serve(jail);
      let ran = false;
      const run = child.call(async () => {
        ran = true;
      });
      await failure(run, "launcher.call_cpu");
      expect(ran).toBe(false);
      await until(() => !alive(seen()?.pid ?? 0));
    });

    test("C-08 a call that ends over its limit is refused, however short", async () => {
      const { jail, seen } = fake(STARTS);
      const child = await serve(jail, { manifest: limits({ cpu_s: 1 }) });
      used(seen(), 0);
      const run = child.call(async () => used(seen(), 1.5));
      await failure(run, "launcher.call_cpu");
    });

    test("C-06 a call to a server that is gone is rejected", async () => {
      const child = await serve(fake(STARTS).jail);
      await child.stop();
      await failure(
        child.call(async () => "late"),
        "launcher.exited",
      );
    });

    test("C-06 an absolute exe outside the server's files is passed as it is", async () => {
      const { jail, seen } = fake(STARTS);
      await serve(jail, { exe });
      expect(seen()?.argv[2]).toBe(exe);
    });

    test("C-09 C-26 stdin and stdout are piped to the host and stderr is dropped", async () => {
      const { jail, seen } = fake(`report()
os.write(2, b"synthetic stderr")
os.write(1, b"echo:" + os.read(0, 100))
os.read(0, 100)
os.write(1, b"eof")`);
      const child = await serve(jail);
      const fds = seen()?.fds ?? {};
      expect([fds["0"], fds["1"], fds["2"]].map((fd) => fd?.devNull)).toEqual([false, false, true]);
      let text = "";
      child.stdout.on("data", (chunk) => {
        text += String(chunk);
      });
      child.stdin.write("ping");
      await until(() => text === "echo:ping");
      child.stdin.end();
      await until(() => text === "echo:pingeof");
    });

    test("C-06 a server that ends without reading its input does not take hostd down", async () => {
      const child = await serve(fake("report()\ntime.sleep(0.2)").jail);
      child.stdin.write(Buffer.alloc(8 * 1024 * 1024));
      await child.exited;
      child.stdin.write("late");
      await Bun.sleep(100);
    });

    test.each([
      ["$TMP to write, which includes reading it", ["$SELF"], ["$TMP"], 1, []],
      ["no $SELF", ["$TMP"], ["$TMP"], 1, ["no-self"]],
      ["no $TMP", ["$SELF"], [], 1, ["no-tmp"]],
      ["$TMP only to read", ["$SELF", "$TMP"], [], 1, ["read-only-tmp"]],
      ["no network", ["$SELF", "$TMP"], ["$TMP"], 0, ["no-network"]],
      ["nothing", [], [], 0, ["no-network", "no-self", "no-tmp"]],
    ])("C-08 a manifest narrows the profile: %s", async (_name, read, write, hosts, expected) => {
      const { jail, seen } = fake(STARTS);
      const allow = MANIFEST.network.allow.slice(0, hosts);
      const narrowed = manifest({ fs: { read, write }, network: { allow } });
      const child = await serve(jail, { manifest: narrowed });
      expect(items(seen())).toEqual(expected);
      expect(child.socket === null).toBe(hosts === 0);
      expect(Object.keys(seen()?.fds ?? {}).includes("4")).toBe(hosts > 0);
    });

    test.each([
      ["writes $SELF", { fs: { read: [], write: ["$SELF", "$TMP"] } }],
      ["writes the home directory", { fs: { read: [], write: ["~/.ssh"] } }],
      ["writes the root", { fs: { read: [], write: ["/"] } }],
      ["reads above $SELF", { fs: { read: ["$SELF/.."], write: [] } }],
      ["names a path below $TMP", { fs: { read: ["$TMP/x"], write: [] } }],
      ["reads $HOME", { fs: { read: ["$HOME"], write: [] } }],
      ["is not a stdio server", { kind: "mcp-http" }],
      ["wants another sandbox", { sandbox: "container" }],
    ])("C-08 a manifest that asks for more than the profile is refused: %s", async (_, over) => {
      const { jail, seen } = fake(STARTS);
      const wider = manifest(over as Partial<ServerOptions["manifest"]>);
      await failure(serve(jail, { manifest: wider }), "launcher.exceeds_profile");
      expect(seen()).toBeUndefined();
      nothingLeft();
    });

    test("C-21 a secret reaches hn-jail in its environment and nowhere else", async () => {
      Object.assign(process.env, { LANG: "C.UTF-8", TZ: "UTC", HN_SYNTHETIC_TOKEN: "zz" });
      const given = { manifest: manifest({ secrets: SECRET }) };
      const secrets = { NOTES_TOKEN: redact(TOKEN) };
      const { jail, seen } = fake(STARTS);
      await serve(jail, { ...given, secrets });
      expect(items(seen())).toEqual(["secret:NOTES_TOKEN"]);
      expect(seen()?.env).toEqual({ LANG: "C.UTF-8", TZ: "UTC", HN_SECRET_NOTES_TOKEN: TOKEN });
      expect(seen()?.argv.join(" ")).not.toContain(TOKEN);
      const refusing = fake("sys.exit(0)", "refusing");
      const run = serve(refusing.jail, { ...given, secrets });
      const error = await failure(run, "launcher.no_status");
      expect(`${error.stack} ${JSON.stringify(error)}`).not.toContain(TOKEN);
    });

    test.each([
      ["missing", {}],
      ["extra", { NOTES_TOKEN: redact(TOKEN), OTHER_TOKEN: redact(TOKEN) }],
      ["under another name", { OTHER_TOKEN: redact(TOKEN) }],
    ])("C-21 a secret that is %s refuses the launch", async (_name, secrets) => {
      const { jail, seen } = fake(STARTS);
      const run = serve(jail, { manifest: manifest({ secrets: SECRET }), secrets });
      const error = await failure(run, "launcher.secrets_mismatch");
      expect(`${error.stack} ${JSON.stringify(error)}`).not.toContain(TOKEN);
      expect(seen()).toBeUndefined();
      nothingLeft();
    });

    test.each([
      ["is the data directory", () => dataDir],
      ["contains the data directory", () => root],
      ["is where the launcher makes its directories", () => temp],
      ["is the home directory", () => homedir()],
      ["contains the home directory", () => dirname(homedir())],
      ["is relative", () => "files"],
      ["is missing", () => join(root, "no-such-files")],
    ])("C-08 a server whose files directory %s is refused", async (_name, directory) => {
      const { jail, seen } = fake(STARTS);
      await failure(serve(jail, { files: directory() }), "launcher.unsafe_directory");
      expect(seen()).toBeUndefined();
      nothingLeft();
    });

    test("C-08 the manifest's limits are set on the child's cgroup", async () => {
      const { jail, seen } = fake(STARTS);
      await serve(jail, { manifest: limits({ mem_mb: 128, pids: 7 }) });
      expect(seen()?.group?.files).toEqual({
        "memory.max": String(128 * 1024 * 1024),
        "memory.swap.max": "0",
        "memory.oom.group": "1",
        "pids.max": "12", // the manifest's, and the jail's own five
        "cpu.max": "100000 100000",
      });
    });

    test("C-08 call_timeout_s and cpu_s count for each call on its own", async () => {
      const { jail, seen } = fake(STARTS);
      const child = await serve(jail, { manifest: limits({ cpu_s: 1, call_timeout_s: 1 }) });
      used(seen(), 50); // before any call
      await Bun.sleep(1100); // and so is this time
      for (const total of [50.7, 51.4]) {
        const result = await child.call(async () => {
          await Bun.sleep(50);
          used(seen(), total);
          await Bun.sleep(600);
          return total;
        });
        expect(result).toBe(total);
      }
      const own = new Error("synthetic");
      expect(await child.call(() => Promise.reject(own)).catch((e: unknown) => e)).toBe(own);
      expect(alive(seen()?.pid ?? 0)).toBe(true);
    }, 15_000);

    test.each([
      [
        "takes too long",
        "launcher.call_timeout",
        { call_timeout_s: 1 },
        async (_: () => void) => {},
      ],
      [
        "uses too much CPU",
        "launcher.call_cpu",
        { cpu_s: 1 },
        async (spend: () => void) => {
          await Bun.sleep(50);
          spend();
        },
      ],
    ])(
      "C-08 a call over a limit ends the server: it %s",
      async (_name, code, over, spend) => {
        const { jail, seen } = fake(STARTS);
        const child = await serve(jail, { manifest: limits(over) });
        used(seen(), 0);
        const run = child.call(async () => {
          await spend(() => used(seen(), 1.5));
          return never();
        });
        await failure(run, code);
        await until(() => !alive(seen()?.pid ?? 0));
      },
      15_000,
    );

    test.each([
      ["was never there", false],
      ["goes away", true],
    ])("C-07 a CPU count that %s ends the server", async (_name, there) => {
      const { jail, seen } = fake(STARTS);
      const child = await serve(jail);
      if (there) used(seen(), 0);
      const run = child.call(async () => {
        await Bun.sleep(50);
        fs.rmSync(join(seen()?.group?.dir ?? "", "cpu.stat"), { force: true });
        return never();
      });
      await failure(run, "launcher.call_cpu");
      await until(() => !alive(seen()?.pid ?? 0));
    });

    test("C-06 a call whose server ends is rejected", async () => {
      const { jail, seen } = fake("report()\nos.read(0, 1)");
      const child = await serve(jail);
      used(seen(), 0);
      const run = child.call(() => {
        child.stdin.write("x");
        return never();
      });
      await failure(run, "launcher.exited");
    });

    test("C-06 a call that cannot kill its server says so", async () => {
      const { jail, seen } = fake(`occupied()\n${STARTS}`);
      const child = await serve(jail, { manifest: limits({ call_timeout_s: 1 }) });
      used(seen(), 0);
      const kill = denyKill();
      try {
        await failure(child.call(never), "launcher.kill_failed");
      } finally {
        kill.mockRestore();
        fs.rmSync(join(seen()?.group?.dir ?? cgroup, "cgroup.events"), { force: true });
      }
    }, 15_000);
  });
});
