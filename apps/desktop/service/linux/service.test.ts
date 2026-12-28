// The starter, run from a temp folder; and with HN_SERVICE_TEST=1 the unit as install.sh leaves it, on a machine with a
// systemd user session and sudo without a password (ADR-0054).
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import * as fs from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { localRouting, runProgram, serveModel } from "@hn/testkit";

describe.skipIf(process.platform !== "linux")("the starter", () => {
  let root = "";
  beforeAll(() => {
    root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "hn-start-")));
  });
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  /** A folder as install.sh makes it, where each hostd says its version, its process id and its arguments. */
  function installed(versions: string[], end = "exit 0") {
    const folder = fs.mkdtempSync(join(root, "i-"));
    fs.copyFileSync(join(import.meta.dir, "start.sh"), join(folder, "start"));
    fs.chmodSync(join(folder, "start"), 0o755);
    fs.mkdirSync(join(folder, "versions"));
    for (const version of versions) {
      const dir = join(folder, "versions", version);
      fs.mkdirSync(dir);
      const script = `#!/bin/sh\necho ${version}\necho $$\nprintf '[%s]\\n' "$@"\n${end}\n`;
      fs.writeFileSync(join(dir, "hostd"), script, { mode: 0o755 });
    }
    return folder;
  }
  const start = (folder: string, ...args: string[]) =>
    runProgram(join(folder, "start"), args, { cwd: "/" });
  const chosen = async (versions: string[]) =>
    (await start(installed(versions))).out.split("\n")[0];

  test.each([
    ["0.9.0", "0.10.0"],
    ["1.9.9", "10.0.0"],
    ["1.0.0-rc.1", "1.0.0"],
    ["1.0.0-rc.2", "1.0.0-rc.10"],
    ["1.0.0", "1.0.1-rc.1"],
  ])("takes the newer of %s and %s", async (older, newer) => {
    expect(await chosen([older, newer])).toBe(newer);
  });

  test("ignores a version that is not complete, a plain file and other names", async () => {
    const folder = installed(["1.0.0", "2.0.0.tmp", "2.0.0-rc.1.tmp", "old", "v9.0.0", "9.0"]);
    fs.writeFileSync(join(folder, "versions", "3.0.0"), "");
    const { code, out } = await start(folder);
    expect([code, out.split("\n")[0]]).toEqual([0, "1.0.0"]);
  });

  test("passes the arguments on as they are", async () => {
    const { out } = await start(installed(["1.0.0"]), "ask", "When is  the gym?", "*");
    expect(out.split("\n").slice(2)).toEqual(["[ask]", "[When is  the gym?]", "[*]", ""]);
  });

  test("works through a link named hn in another folder", async () => {
    const folder = installed(["1.0.0"]);
    const bin = fs.mkdtempSync(join(root, "bin-"));
    fs.symlinkSync(join(folder, "start"), join(bin, "hn"));
    const { code, out } = await runProgram(join(bin, "hn"), ["status"], { cwd: bin });
    expect([code, out.split("\n")[0]]).toEqual([0, "1.0.0"]);
  });

  test("ends with the code of hostd", async () => {
    expect((await start(installed(["1.0.0"], "exit 7"))).code).toBe(7);
  });

  test("hostd takes over its process, so that it is alone in the cgroup of the unit", () => {
    const folder = installed(["1.0.0"]);
    const { pid, stdout } = spawnSync(join(folder, "start"), [], { encoding: "utf8" });
    expect(stdout.split("\n")[1]).toBe(String(pid));
  });

  test.each([[[]], [["1.0.0.tmp", "old"]]])(
    "with no complete version (%j) ends with 78 and names the folder",
    async (versions) => {
      const folder = installed(versions);
      const { code, out, err } = await start(folder);
      expect([code, out]).toEqual([78, ""]);
      expect(err).toContain(join(folder, "versions"));
    },
  );
});

const uid = process.getuid?.() ?? 0;
const sysctl = "/proc/sys/kernel/apparmor_restrict_unprivileged_userns";
const isRestricted = fs.existsSync(sysctl) && fs.readFileSync(sysctl, "utf8").trim() === "1";

describe.skipIf(process.env.HN_SERVICE_TEST !== "1")("the installed service", () => {
  const profile = "/etc/apparmor.d/homenode";
  const dropIn = join(homedir(), ".config/systemd/user/homenode.service.d/test.conf");
  const session = {
    ...(process.env as Record<string, string>),
    XDG_RUNTIME_DIR: `/run/user/${uid}`,
    DBUS_SESSION_BUS_ADDRESS: `unix:path=/run/user/${uid}/bus`,
  };
  let root = "";
  let data = "";
  let llm: Awaited<ReturnType<typeof serveModel>> | undefined;

  const run = (file: string, ...args: string[]) => runProgram(file, args, { env: session });
  async function must(file: string, ...args: string[]) {
    const { code, out, err } = await run(file, ...args);
    if (code !== 0) throw new Error(`${file} ${args.join(" ")}: ${code} ${err}`);
    return out.trim();
  }
  const systemctl = (...args: string[]) => must("systemctl", "--user", ...args);
  const show = (property: string, unit = "homenode") =>
    systemctl("show", "-p", property, "--value", unit);
  const hnEnv = () => ({ ...session, HN_DATA_DIR: data });
  const hn = (...args: string[]) => runProgram("/usr/local/bin/hn", args, { env: hnEnv() });

  async function until(what: string, check: () => unknown, ms = 30_000) {
    for (const end = Date.now() + ms; !(await check()); ) {
      if (Date.now() > end) throw new Error(`not in ${ms} ms: ${what}`);
      await Bun.sleep(200);
    }
  }
  const agentsCanStart = () =>
    until("hn status says that agents can start", async () =>
      (await hn("status")).out.includes("agents: can start here"),
    );

  async function setDataDir(dir: string) {
    fs.writeFileSync(dropIn, `[Service]\nEnvironment=HN_DATA_DIR=${dir}\n`);
    await systemctl("daemon-reload");
  }
  /** A model for the next start of hostd, which reads the settings only then. */
  async function model(script: Parameters<typeof serveModel>[0]) {
    llm = await serveModel(script);
    const settings = { nodeKeyPlace: "file", llamaServerPort: llm.port };
    fs.writeFileSync(join(data, "settings.json"), JSON.stringify(settings));
    return llm;
  }

  const cgroup = async () => join("/sys/fs/cgroup", await show("ControlGroup"));
  /** The group and every group below it. */
  const groups = (dir: string): string[] => [
    dir,
    ...fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .flatMap((entry) => groups(join(dir, entry.name))),
  ];
  const pidsIn = (dirs: string[]) =>
    dirs.flatMap((dir) =>
      fs.readFileSync(join(dir, "cgroup.procs"), "utf8").split("\n").filter(Boolean),
    );
  const allGone = (pids: string[]) =>
    until(`processes ${pids} are gone`, () => pids.every((pid) => !fs.existsSync(`/proc/${pid}`)));

  /** Leaves an `hn ask` running whose model stays silent, so that its agent lives. */
  async function waitingAgent() {
    const silent = await model({ silent: true });
    await systemctl("start", "homenode");
    await agentsCanStart();
    const asking = spawn("/usr/local/bin/hn", ["ask", "When is the gym?"], {
      env: hnEnv(),
      stdio: "ignore",
    });
    const ended = once(asking, "close");
    await until("the agent asks the model", () => silent.requests.length > 0);
    const unit = await cgroup();
    // hostd is in the group `hostd`; every other group is that of a child.
    const children = groups(unit).filter((dir) => dir !== unit && basename(dir) !== "hostd");
    const end = async () => {
      asking.kill("SIGKILL");
      await ended;
    };
    return { unit, children, pids: pidsIn(groups(unit)), childPids: pidsIn(children), end };
  }

  /** A test that shows what systemd saw when it fails. */
  const it = (name: string, body: () => Promise<void>, skip = false) =>
    test.skipIf(skip)(
      name,
      async () => {
        try {
          await body();
        } catch (error) {
          const journal = await run(
            "journalctl",
            "--user",
            "-u",
            "homenode",
            "--no-pager",
            "-n100",
          );
          const status = await run("systemctl", "--user", "status", "--no-pager", "homenode");
          console.log(journal.out, journal.err, status.out, status.err);
          throw error;
        }
      },
      150_000,
    );

  beforeAll(async () => {
    root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "hn-service-")));
    data = join(root, "data");
    fs.mkdirSync(data, { mode: 0o700 });
    fs.writeFileSync(join(data, "model-routing.json"), JSON.stringify(localRouting()));
    fs.mkdirSync(dirname(dropIn), { recursive: true });
    await setDataDir(data);
  }, 60_000);

  afterEach(async () => {
    await run("systemctl", "--user", "stop", "homenode");
    await run("systemctl", "--user", "reset-failed", "homenode");
    await llm?.stop();
    llm = undefined;
  }, 60_000);

  afterAll(async () => {
    await run("systemctl", "--user", "disable", "--now", "homenode");
    fs.rmSync(dropIn, { force: true });
    await run("systemctl", "--user", "daemon-reload");
    fs.rmSync(root, { recursive: true, force: true });
  }, 60_000);

  it("starts at login, and an agent answers from the jail", async () => {
    const scripted = await model({ answer: "The gym is at 15:30." });
    await systemctl("enable", "--now", "homenode");
    expect(await systemctl("is-enabled", "homenode")).toBe("enabled");
    expect((await show("Wants", "default.target")).split(" ")).toContain("homenode.service");
    await agentsCanStart();
    const { code, out } = await hn("ask", "When is the gym?");
    expect([code, out.trim()]).toEqual([0, "The gym is at 15:30."]);
    expect(scripted.requests.length).toBeGreaterThan(0);
    const program = fs.readlinkSync(`/proc/${await show("MainPID")}/exe`);
    expect(program).toMatch(/^\/usr\/lib\/homenode\/versions\/[^/]+\/hostd$/);
  });

  it("C-07 C-08 an agent has its cgroup and profile, and stop leaves nothing behind", async () => {
    const agent = await waitingAgent();
    try {
      expect(agent.childPids.length).toBeGreaterThan(0);
      for (const group of agent.children) {
        const limit = (file: string) => fs.readFileSync(join(group, file), "utf8").trim();
        for (const file of ["memory.max", "pids.max", "cpu.max"]) {
          expect([file, limit(file).startsWith("max")]).toEqual([file, false]);
        }
      }
      if (isRestricted) {
        const labels: string[] = [];
        for (const pid of agent.childPids) {
          const exe = await run("sudo", "readlink", `/proc/${pid}/exe`);
          if (basename(exe.out.trim()) !== "agentd") continue;
          labels.push(await must("sudo", "cat", `/proc/${pid}/attr/current`));
        }
        expect(labels.length).toBeGreaterThan(0);
        for (const label of labels) expect(label).toContain("homenode_child");
      }
      await systemctl("stop", "homenode");
      await allGone(agent.pids);
      expect(fs.existsSync(agent.unit)).toBe(false);
      expect([await show("Result"), await show("ExecMainStatus")]).toEqual(["success", "0"]);
    } finally {
      await agent.end();
    }
  });

  it("after a crash hostd is started again, and the old children are gone", async () => {
    const agent = await waitingAgent();
    try {
      expect(agent.childPids.length).toBeGreaterThan(0);
      const old = await show("MainPID");
      process.kill(Number(old), "SIGKILL");
      await until("a new hostd is active", async () => {
        const pid = await show("MainPID");
        return pid !== "0" && pid !== old && (await show("ActiveState")) === "active";
      });
      expect(await show("NRestarts")).toBe("1");
      await allGone(agent.pids);
      await agentsCanStart();
    } finally {
      await agent.end();
    }
  });

  // `failed` is also passed through on the way to a restart. Only SubState says that it is the end.
  const hasFailed = async () =>
    (await show("ActiveState")) === "failed" && (await show("SubState")) === "failed";

  it("a hostd that crashes each time is restarted only a few times", async () => {
    const file = join(root, "file");
    fs.writeFileSync(file, "");
    await setDataDir(join(file, "data"));
    try {
      await run("systemctl", "--user", "start", "homenode");
      await until("the unit has failed", hasFailed, 60_000);
      const restarts = Number(await show("NRestarts"));
      expect(restarts).toBeGreaterThanOrEqual(1);
      expect(restarts).toBeLessThanOrEqual(5);
      expect(await show("ExecMainStatus")).toBe("1");
      await Bun.sleep(8_000); // longer than RestartSec
      expect([await hasFailed(), await show("NRestarts")]).toEqual([true, String(restarts)]);
    } finally {
      await setDataDir(data);
    }
  });

  it("a wrong setting does not restart it", async () => {
    fs.writeFileSync(join(data, "settings.json"), JSON.stringify({ colour: 1 }));
    await run("systemctl", "--user", "start", "homenode");
    await until("the unit has failed", hasFailed);
    await Bun.sleep(8_000);
    const seen = [await hasFailed(), await show("NRestarts"), await show("ExecMainStatus")];
    expect(seen).toEqual([true, "0", "78"]);
  });

  it(
    "C-07 without our AppArmor profile no agent starts, and hn status says why",
    async () => {
      const scripted = await model({ answer: "No agent may say this." });
      await systemctl("start", "homenode");
      await agentsCanStart();
      // Our profile gives the namespace to no other call of bubblewrap.
      const plain = "--unshare-user --ro-bind / / /usr/bin/true".split(" ");
      expect((await run("/usr/bin/bwrap", ...plain)).code).not.toBe(0);
      try {
        await must("sudo", "apparmor_parser", "--remove", profile);
        const status = await hn("status");
        expect(status.out).toContain("hostd: running");
        expect(status.out).toContain("agents: cannot start here");
        expect(status.out).toMatch(/namespace|apparmor/i);
        const asked = await hn("ask", "When is the gym?");
        expect([asked.code === 0, asked.out]).toEqual([false, ""]);
        expect(scripted.requests).toEqual([]);
      } finally {
        await must("sudo", "apparmor_parser", "--replace", profile);
      }
      await agentsCanStart();
    },
    !isRestricted,
  );
});
