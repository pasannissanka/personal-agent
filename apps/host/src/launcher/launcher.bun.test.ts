import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Duplex } from "node:stream";
import {
  type ChildKind,
  LaunchError,
  type LaunchedChild,
  type LaunchOptions,
  launch,
} from "./index";

/** What the fake hn-jail writes down about the way it was started. */
interface Seen {
  pid: number;
  argv: string[];
  env: Record<string, string>;
  fds: Record<string, { file: string; devNull: boolean }>;
  socketNames?: string[];
  helper?: number;
}

const ENV = ["LANG", "TZ", "TMPDIR", "HN_SYNTHETIC_TOKEN"] as const;
const saved = ENV.map((name) => [name, process.env[name]] as const);
let root = "";
let dataDir = "";
let temp = ""; // TMPDIR. Its name starts with dataDir's, which is not an overlap.
let exe = "";
const fakes: (() => Seen | undefined)[] = [];
const children: LaunchedChild[] = [];

/** A stand-in for hn-jail: records how it was called to `<jail>.seen`, then runs `body`. */
function fake(body: string, name = "jail") {
  const jail = join(root, name);
  fs.writeFileSync(
    jail,
    `#!${Bun.which("python3")}
import json, os, signal, socket, stat, sys, time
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
  const options = { kind: "agentd", jail, exe, dataDir, timeoutMs: 5000, ...over } as const;
  const child = await launch(options);
  children.push(child);
  return child;
}
async function failure(run: Promise<LaunchedChild>, code: string) {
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
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  const stat = `/proc/${pid}/stat`;
  return !(fs.existsSync(stat) && / Z /.test(fs.readFileSync(stat, "utf8")));
}
async function until(done: () => boolean) {
  for (let i = 0; i < 300 && !done(); i++) await Bun.sleep(10);
  expect(done()).toBe(true);
}
/** $SELF and $TMP as the fake was given them. */
const dirsOf = (seen: Seen | undefined) => [seen?.argv[3] ?? "", seen?.argv[4] ?? ""] as const;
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
    fs.writeFileSync(exe, "", { mode: 0o755 });
    process.env.TMPDIR = temp;
  });
  afterEach(() => {
    for (const child of children.splice(0)) child.stop();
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
      child.stop();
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
    expect(Object.keys(seen()?.fds ?? {})).not.toContain("4");
  });

  test("C-01 only LANG and TZ reach the jail", async () => {
    Object.assign(process.env, { LANG: "C.UTF-8", TZ: "UTC", HN_SYNTHETIC_TOKEN: "zz-synthetic" });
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
    child.stop();
    await child.exited;
    await until(() => !alive(pid) && !alive(helper));
    expect(fs.readdirSync(temp)).toEqual([]);
    expect(fs.readFileSync(join(victim, "keep"), "utf8")).toBe("keep");
  });
});
