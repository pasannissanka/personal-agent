import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { redact } from "@hn/log";
import { readRepoFile } from "@hn/testkit";
import { validate } from "@hn/validate";
import * as launcher from "./index";
import { type LaunchedChild, launch } from "./index";

const jail = process.env.HN_JAIL_BIN;
const probe = join(import.meta.dir, "../../fixtures/launcher/jail-probe.ts");

const hostd = join(import.meta.dir, "../../fixtures/launcher/hostd.ts");
// A delegated cgroup v2 directory with no processes, with memory, pids and cpu available. This
// process must be allowed to move its own children into it.
const cgroup = process.env.HN_TEST_CGROUP ?? "";

// Needs the real hn-jail and a kernel it accepts, so it runs only where HN_JAIL_BIN names the binary:
// CI's Linux jail job. There a missing cgroup is a failure, never a skip (C-07).
if (jail && !cgroup) throw new Error("HN_JAIL_BIN is set, so HN_TEST_CGROUP must be too");

/** Processes that run the child's binary, or were told to: hn-jail and bwrap name it too. */
function running(exe: string) {
  return fs.readdirSync("/proc").filter((pid) => {
    try {
      return /^\d+$/.test(pid) && fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").includes(exe);
    } catch {
      return false; // it ended while we looked
    }
  });
}
/** Waits until it is done, `times` looks in a row. */
async function until(done: () => boolean, times = 1) {
  let seen = done() ? 1 : 0;
  for (let i = 0; i < 1000 && seen < times; i++) {
    await Bun.sleep(10);
    seen = done() ? seen + 1 : 0;
  }
  expect(seen).toBe(times);
}
/** The one child that the records of a dataDir name. */
function recorded(dataDir: string): { root: string; group: string; file: string } {
  const children = join(dataDir, "children");
  const names = fs.readdirSync(children);
  expect(names).toHaveLength(1);
  const file = join(children, names[0] ?? "");
  return { ...JSON.parse(fs.readFileSync(file, "utf8")), file };
}
function count(file: string, key = "") {
  const text = fs.readFileSync(file, "utf8");
  return Number(key ? new RegExp(`^${key} (\\d+)`, "m").exec(text)?.[1] : text);
}
/** A separate hostd. `say` writes it a line; `output` is what it has printed. */
function hostProcess(options: object) {
  const host = spawn(process.execPath, [hostd, JSON.stringify(options)], {
    stdio: ["pipe", "pipe", "inherit"],
  });
  let text = "";
  host.stdout?.on("data", (chunk) => {
    text += String(chunk);
  });
  const answer = async (n = 0) => {
    await until(() => text.split("\n").length > n + 1);
    return JSON.parse(text.split("\n")[n] ?? "");
  };
  return { host, say: () => host.stdin?.write("go\n"), answer };
}
async function dropGroup(group: string) {
  fs.writeFileSync(join(group, "cgroup.kill"), "1");
  await until(() => count(join(group, "cgroup.events"), "populated") === 0);
  const below = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) below(join(dir, entry.name));
    }
    fs.rmdirSync(dir);
  };
  below(group);
}

describe.skipIf(!jail)("launcher with the real hn-jail", () => {
  let root = "";
  let exe = "";
  let child: LaunchedChild | undefined;
  const credentials = process.env.CREDENTIALS_DIRECTORY;

  beforeAll(() => {
    // So that the groups below have the controllers, whichever test runs first.
    fs.writeFileSync(join(cgroup, "cgroup.subtree_control"), "+memory +pids +cpu");
    root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "hn-jail-probe-")));
    const out = join(root, "agentd");
    exe = out;
    const built = Bun.spawnSync([process.execPath, "build", "--compile", probe, "--outfile", out]);
    expect(built.exitCode).toBe(0);
  }, 60_000);
  afterEach(async () => {
    await child?.stop();
    await child?.exited;
    child = undefined;
  });
  afterAll(() => {
    if (credentials === undefined) delete process.env.CREDENTIALS_DIRECTORY;
    else process.env.CREDENTIALS_DIRECTORY = credentials;
    fs.rmSync(root, { recursive: true, force: true });
  });

  function options(name: string) {
    const dataDir = join(root, name);
    fs.mkdirSync(dataDir);
    return { kind: "agentd", jail: jail ?? "", exe, dataDir, timeoutMs: 20_000 } as const;
  }
  /** Launches the probe and reads what it says, line by line. */
  async function probeChild(name: string) {
    const given = options(name);
    child = await launch({ ...given, cgroup });
    const socket = child.socket;
    if (!socket) throw new Error("agentd has a socket");
    let text = "";
    socket.on("data", (chunk) => {
      text += String(chunk);
    });
    const line = async (n: number) => {
      await until(() => text.split("\n").length > n + 1);
      return JSON.parse(text.split("\n")[n] ?? "");
    };
    expect(await line(0)).toEqual({ bun: Bun.version });
    const send = (message: object) => socket.write(`${JSON.stringify(message)}\n`);
    return { child, line, send, dataDir: given.dataDir };
  }

  test("C-01 agentd cannot open the database or keychain", async () => {
    const secrets = join(root, "credentials");
    fs.mkdirSync(secrets);
    process.env.CREDENTIALS_DIRECTORY = secrets; // set before the launch, so it could leak into it
    const probed = await probeChild("data");
    const dataDir = probed.dataDir;
    const canaries = [
      join(dataDir, "node.db"),
      join(dataDir, "node.db.key"),
      join(dataDir, "node.db.key.draft"),
      join(secrets, "node-key"),
    ];
    for (const file of canaries) fs.writeFileSync(file, "zz-synthetic-canary");
    // Its own binary is the control: the probe can tell a readable path from an unreadable one.
    const paths = [exe, ...canaries, "/run/secrets", secrets, homedir()];
    probed.send({ paths });
    expect(await probed.line(1)).toEqual({ readable: [exe] });

    // C-06: stop() reaches the child although hn-jail gave it a session of its own.
    expect(running(exe)).not.toEqual([]);
    await probed.child.stop();
    await until(() => running(exe).length === 0);
  }, 30_000);

  test("C-08 a fork bomb in the child stops at pids.max and the host can still spawn", async () => {
    const probed = await probeChild("bomb");
    const { root: made, group, file } = recorded(probed.dataDir);
    probed.send({ bomb: true });
    await until(() => count(join(group, "pids.events"), "max") > 0);
    expect(count(join(group, "pids.current"))).toBeLessThanOrEqual(256);
    expect(Bun.spawnSync(["true"]).exitCode).toBe(0);
    await probed.child.stop();
    expect(await probed.child.exited).toEqual({ removed: true });
    expect([made, group, file].filter(fs.existsSync)).toEqual([]);
    expect(running(exe)).toEqual([]);
  }, 60_000);

  test("C-08 a child that takes more memory than its limit is killed whole", async () => {
    const probed = await probeChild("hog");
    probed.send({ hog: true });
    expect(await probed.child.exited).toEqual({ removed: true });
    await until(() => running(exe).length === 0);
  }, 60_000);

  test("C-06 a killed hostd leaves no child, and the next launch removes what it left", async () => {
    const given = options("crash");
    const { host, say, answer } = hostProcess({ ...given, cgroup });
    say();
    expect(await answer()).toEqual({ started: true });
    const left = recorded(given.dataDir);
    expect(running(exe).filter((pid) => pid !== String(host.pid))).not.toEqual([]);
    host.kill("SIGKILL");
    await until(() => running(exe).length === 0);
    expect([left.root, left.group, left.file].filter(fs.existsSync)).toHaveLength(3);
    child = await launch({ ...given, cgroup });
    expect([left.root, left.group, left.file].filter(fs.existsSync)).toEqual([]);
  }, 60_000);

  test("C-06 a hostd killed at any moment of a launch leaves no child", async () => {
    const given = options("crash-early");
    for (let delay = 0; delay < 100; delay += 5) {
      const { host, say } = hostProcess({ ...given, cgroup });
      const records = join(given.dataDir, "children");
      const before = fs.existsSync(records) ? fs.readdirSync(records) : [];
      say();
      // The launch writes its record just before it makes anything else. A name with a dot is only the draft of one: a
      // hostd killed then has made nothing, and leaves that file.
      await until(
        () =>
          fs.existsSync(records) &&
          fs.readdirSync(records).some((r) => !r.startsWith(".") && !before.includes(r)),
      );
      await Bun.sleep(delay);
      host.kill("SIGKILL");
      // hn-jail may still be starting when hostd dies, and a look at /proc is no snapshot. It ends when it finds
      // nobody to report to, so one look that finds nothing can come too early.
      await until(() => running(exe).length === 0, 20);
    }
    child = await launch({ ...given, cgroup });
    expect(fs.readdirSync(join(given.dataDir, "children"))).toHaveLength(1);
  }, 120_000);

  test("C-09 a stdio server has pipes, its secret and its files, and a call has a CPU limit", async () => {
    const files = join(root, "server-files");
    fs.mkdirSync(files);
    fs.writeFileSync(join(files, "data"), "synthetic file of the server");
    const source = join(import.meta.dir, "../../fixtures/launcher/mcp-server.ts");
    const out = join(files, "server");
    const built = Bun.spawnSync([process.execPath, "build", "--compile", source, "--outfile", out]);
    expect(built.exitCode).toBe(0);
    const { dataDir } = options("server");
    const server = await launcher.launchServer({
      jail: jail ?? "",
      dataDir,
      cgroup,
      timeoutMs: 20_000,
      exe: "$SELF/server",
      args: ["$SELF"],
      files,
      manifest: {
        kind: "mcp-stdio",
        sandbox: "os",
        data_in: ["shareable"],
        fs: { read: ["$SELF"], write: ["$TMP"] },
        network: { allow: ["api.notes.example.test:443"] },
        secrets: [{ env: "NOTES_TOKEN", vault: "notes/oauth" }],
        limits: { mem_mb: 512, pids: 64, cpu_s: 1, call_timeout_s: 30 },
      },
      secrets: { NOTES_TOKEN: redact("synthetic-notes-token") },
    });
    child = server;
    let text = "";
    server.stdout.on("data", (chunk) => {
      text += String(chunk);
    });
    const { root: made } = recorded(dataDir);
    const echo = "p".repeat(2_000_000); // more than any buffer on the way holds
    const answer = await server.call(async () => {
      server.stdin.write(`${JSON.stringify({ echo })}\n`);
      await until(() => text.includes("\n"));
      return JSON.parse(text);
    });
    expect(answer).toEqual({
      echo,
      stdio: ["fifo", "fifo"],
      secret: "synthetic-notes-token",
      file: "synthetic file of the server",
    });
    const copy = join(made, "self", "server");
    expect(running(copy)).not.toEqual([]);
    const spun = server.call(() => {
      server.stdin.write(`${JSON.stringify({ spin: true })}\n`);
      return new Promise<never>(() => {});
    });
    await expect(spun).rejects.toMatchObject({ code: "launcher.call_cpu" });
    await until(() => running(copy).length === 0);
    expect(await server.exited).toEqual({ removed: true });
  }, 60_000);

  test("C-08 the real engined answers a request under its profile", async () => {
    // Built beside hn-jail. A missing one is a failure, never a skip.
    const engined = join(dirname(jail ?? ""), "engined");
    expect(fs.existsSync(engined)).toBe(true);
    const request = readRepoFile("specs/fixtures/solve-request/v0/valid/two-days-with-rules.json");
    const { dataDir } = options("engined");
    const given = { jail: jail ?? "", exe: engined, dataDir, cgroup, timeoutMs: 20_000 };
    const answer = JSON.parse(await launcher.runEngined(given, request));
    expect(validate("solve-result", answer)).toMatchObject({ ok: true });
    expect(answer.status).toBe("solved");
    expect(running(engined)).toEqual([]);
  }, 60_000);

  test.each([
    ["alone in it", false, { started: true }],
    ["sharing it", true, { code: "launcher.no_limits" }],
  ])(
    "C-08 the default cgroup is hostd's own: a hostd %s",
    async (name, shared, expected) => {
      const own = fs.mkdtempSync(join(cgroup, "own-"));
      const { host, say, answer } = hostProcess(options(name.replaceAll(" ", "-")));
      const other = shared ? spawn("sleep", ["600"], { stdio: "ignore" }) : undefined;
      try {
        for (const pid of [host.pid, other?.pid]) {
          if (pid) fs.writeFileSync(join(own, "cgroup.procs"), String(pid));
        }
        say();
        expect(await answer()).toEqual(expected);
        say(); // stops the child, or after a refusal launches once more
        if (shared) {
          expect(await answer(1)).toEqual(expected);
          // The first launch moved hostd into a leaf; the second must not go a level further.
          expect(fs.existsSync(join(own, "hostd"))).toBe(true);
          expect(fs.existsSync(join(own, "hostd", "hostd"))).toBe(false);
        }
        await until(() => host.exitCode !== null);
      } finally {
        other?.kill("SIGKILL");
        await dropGroup(own);
      }
    },
    60_000,
  );
});
