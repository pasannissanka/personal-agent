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

  test("C-07 hostd gets no variable of Bun, and the others as they were", async () => {
    // Each hostd keeps what it got, in a file for the check and one for the start.
    const keep = `cat /proc/$$/environ > "$0.env-\${1:-start}"`;
    const folder = installed(["1.0.0", "1.1.0"], keep);
    const kept = {
      PATH: process.env.PATH ?? "",
      HOME: root,
      HN_SYNTHETIC: "two  words\nBUN_IN_A_VALUE=1 *",
      MY_BUN_OPTIONS: "stays",
    };
    const bun = {
      BUN_OPTIONS: "--preload /nowhere.js",
      BUN_BE_BUN: "1",
      BUN_INSPECT: "ws://127.0.0.1:1/x",
      BUN_INSPECT_PRELOAD: "/nowhere.js",
      BUN_HN_MADE_UP: "",
    };
    const env = { ...kept, ...bun };
    expect((await runProgram(join(folder, "start"), [], { cwd: "/", env })).code).toBe(0);
    for (const call of ["self-test", "start"]) {
      const file = join(folder, "versions", "1.1.0", `hostd.env-${call}`);
      const entries = fs.readFileSync(file, "utf8").split("\0").filter(Boolean);
      const got = Object.fromEntries(
        entries.map((e) => [e.slice(0, e.indexOf("=")), e.slice(e.indexOf("=") + 1)]),
      );
      expect([call, Object.keys(got).filter((name) => name.startsWith("BUN_"))]).toEqual([
        call,
        [],
      ]);
      expect(got).toMatchObject(kept);
    }
  });

  test("C-07 hostd does not start when Bun's variables cannot be removed", async () => {
    const folder = installed(["1.0.0"]);
    // Everything that the starter needs, but not `env`.
    const bin = fs.mkdtempSync(join(root, "bin-"));
    for (const name of ["basename", "dirname", "grep", "head", "readlink", "sed", "sort", "tail"]) {
      fs.symlinkSync(Bun.which(name) ?? "", join(bin, name));
    }
    const run = () =>
      runProgram(join(folder, "start"), [], {
        cwd: "/",
        env: { PATH: bin, HOME: root, BUN_OPTIONS: "--smol" },
      });
    const { code, out } = await run();
    expect([code, out]).toEqual([78, ""]);
    fs.symlinkSync(Bun.which("env") ?? "", join(bin, "env"));
    expect((await run()).code).toBe(0);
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

describe.skipIf(process.platform !== "linux")("the starter goes back", () => {
  let root = "";
  beforeAll(() => {
    root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "hn-back-")));
  });
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  const works = "exit 0";
  /** As a hostd that ends before it can write down why. */
  const crashes = "kill -9 $$";
  /** As hostd does it when it serves. */
  const serves = (version: string) => `echo "${version} good" > "$HN_DATA_DIR/version-marks"`;

  /** Versions whose hostd does this at a start, and this for `self-test`. */
  function node(marks: string, versions: Record<string, { start?: string; check?: string }>) {
    const folder = fs.mkdtempSync(join(root, "n-"));
    const [data, bin] = [join(folder, "data"), join(folder, "bin")];
    fs.copyFileSync(join(import.meta.dir, "start.sh"), join(folder, "start"));
    fs.chmodSync(join(folder, "start"), 0o755);
    for (const dir of [data, bin]) fs.mkdirSync(dir);
    if (marks) fs.writeFileSync(join(data, "version-marks"), marks);
    for (const [version, { start = works, check = works }] of Object.entries(versions)) {
      const dir = join(folder, "versions", version);
      fs.mkdirSync(dir, { recursive: true });
      const script = `#!/bin/sh\necho "${version} $*" >> "${folder}/calls"\nif [ "$1" = self-test ]; then ${check}; else ${start}; fi\n`;
      fs.writeFileSync(join(dir, "hostd"), script, { mode: 0o755 });
    }
    return {
      bin,
      data,
      folder,
      // In a session of its own, so that a cut can end the starter and all that it has started.
      start: (...args: string[]) =>
        runProgram("setsid", ["--wait", join(folder, "start"), ...args], {
          cwd: "/",
          env: { PATH: `${bin}:${process.env.PATH}`, HN_DATA_DIR: data },
        }),
      marks: () => fs.readFileSync(join(data, "version-marks"), "utf8"),
      /** What the hostds were called with since the last time. */
      calls() {
        const file = join(folder, "calls");
        const said = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
        fs.rmSync(file, { force: true });
        return said.split("\n").filter(Boolean);
      },
    };
  }

  test("after three starts without an answer, once and for good", async () => {
    const it = node("1.2.0 good\n", { "1.2.0": {}, "1.3.0": { start: crashes } });
    await it.start();
    expect(it.calls()).toEqual(["1.3.0 self-test", "1.3.0 "]);
    for (const count of [2, 3]) {
      await it.start();
      expect(it.calls()).toEqual(["1.3.0 "]);
      expect(it.marks()).toBe(`1.2.0 good\n1.3.0 starts ${count}\n`);
    }
    const { err } = await it.start();
    expect(err).toContain("Home Node 1.3.0 does not start (starter.no_answer)");
    expect((await it.start()).err).toBe("");
    await it.start("status");
    expect(it.calls()).toEqual(["1.2.0 ", "1.2.0 ", "1.2.0 status"]);
    expect(it.marks()).toBe("1.2.0 good\n1.3.0 failed starter.no_answer\n");
    expect(fs.statSync(join(it.data, "version-marks")).mode & 0o777).toBe(0o600);
  });

  test("a version that fails its check is left before it opens the data", async () => {
    const it = node("", { "1.2.0": {}, "1.3.0": { check: "exit 1" } });
    await it.start();
    await it.start();
    expect(it.calls()).toEqual(["1.3.0 self-test", "1.2.0 ", "1.2.0 "]);
    expect(it.marks()).toBe("1.3.0 failed starter.check_failed\n");
  });

  test("the code that hostd wrote down is kept", async () => {
    const it = node("1.3.0 starts 3 store.closed\n", { "1.2.0": {}, "1.3.0": {} });
    await it.start();
    expect([it.calls(), it.marks()]).toEqual([["1.2.0 "], "1.3.0 failed store.closed\n"]);
    const odd = node("1.3.0 starts 10 \u001b[31mCanary\n", { "1.2.0": {}, "1.3.0": {} });
    expect((await odd.start()).err).not.toContain("Canary");
    expect(odd.marks()).toBe("1.3.0 failed starter.no_answer\n");
  });

  test("hostd starts also when nobody can read the marks, and they stay as they are", async () => {
    const it = node("", { "1.2.0": {}, "1.3.0": {} });
    // A folder, because root can read every file.
    fs.mkdirSync(join(it.data, "version-marks"));
    expect([(await it.start()).code, (await it.start("status")).code]).toEqual([0, 0]);
    expect(it.calls()).toEqual(["1.3.0 self-test", "1.3.0 ", "1.3.0 status"]);
    expect(fs.readdirSync(join(it.data, "version-marks"))).toEqual([]);
    if (process.getuid?.() === 0) return;
    fs.rmdirSync(join(it.data, "version-marks"));
    fs.writeFileSync(join(it.data, "version-marks"), "1.3.0 failed a.b\n", { mode: 0o000 });
    expect((await it.start()).code).toBe(0);
    expect(it.calls()).toEqual(["1.3.0 self-test", "1.3.0 "]);
  });

  test.each([
    ["is good", "1.3.0 good\n", ["1.2.0", "1.3.0"]],
    ["is good, with more words", "1.3.0 good later\n", ["1.2.0", "1.3.0"]],
    ["is the only one", "1.3.0 failed store.rolled_back\n", ["1.3.0"]],
    ["follows only failed ones", "1.2.0 failed a.b\n1.3.0 failed a.b\n", ["1.2.0", "1.3.0"]],
  ])("the newest version stays when it %s", async (_, marks, versions) => {
    const it = node(marks, Object.fromEntries(versions.map((v) => [v, { start: crashes }])));
    for (let count = 0; count < 5; count++) await it.start();
    expect([it.calls(), it.marks()]).toEqual([Array(5).fill("1.3.0 "), marks]);
  });

  test("it prefers one that has served, and gives a newer one its own chance", async () => {
    const marks = "1.0.0 good\n1.1.0 failed a.b\n1.3.0 failed a.b\n";
    const it = node(marks, { "1.0.0": {}, "1.1.0": {}, "1.2.0": {}, "1.3.0": {} });
    await it.start();
    expect(it.calls()).toEqual(["1.0.0 "]);
    fs.renameSync(join(it.folder, "versions/1.1.0"), join(it.folder, "versions/1.4.0"));
    await it.start();
    expect(it.marks()).toBe(`${marks}1.4.0 starts 1\n`);
  });

  test("a command is no start, and unknown words count as no mark", async () => {
    const marks = "9.0.0 new words\n1.3.0 paused 3\n";
    const it = node(marks, { "1.2.0": {}, "1.3.0": {} });
    for (let count = 0; count < 5; count++) await it.start("status");
    expect([it.calls(), it.marks()]).toEqual([Array(5).fill("1.3.0 status"), marks]);
    await it.start();
    expect(it.marks()).toBe("9.0.0 new words\n1.3.0 starts 1\n");
  });

  test("hostd starts also where the mark cannot be stored", async () => {
    const it = node("", { "1.2.0": {}, "1.3.0": {} });
    fs.rmSync(it.data, { recursive: true });
    expect((await it.start()).code).toBe(0);
    expect(it.calls()).toEqual(["1.3.0 self-test", "1.3.0 "]);
  });

  // Each step that changes a file, before and after it is done.
  const cuts = ["sync", "mv"].flatMap((step) =>
    [1, 2, 3, 4].flatMap((nth) => [
      { step, nth, when: "before" },
      { step, nth, when: "after" },
    ]),
  );
  /** Ends the starter with SIGKILL at this step. */
  function cutAt(it: ReturnType<typeof node>, { step, nth, when }: (typeof cuts)[number]) {
    const real = Bun.which(step);
    const count = join(it.folder, "count");
    fs.writeFileSync(
      join(it.bin, step),
      `#!/bin/sh
echo x >> ${count}
[ "$(wc -l < ${count})" = ${nth} ] || exec ${real} "$@"
[ ${when} = before ] || ${real} "$@"
kill -9 0
`,
      { mode: 0o755 },
    );
  }

  test.each(cuts)(
    "a power cut $when $step number $nth leaves a version that starts",
    async (cut) => {
      const bad = node("1.2.0 good\n", { "1.2.0": {}, "1.3.0": { start: crashes } });
      cutAt(bad, cut);
      // The starts that are due, the one that was cut and one more.
      for (let count = 0; count < 6; count++) await bad.start();
      const starts = bad.calls().filter((call) => call !== "1.3.0 self-test");
      // Never back to the one that failed.
      expect(starts.join("")).toMatch(/^(1\.3\.0 ){2,3}(1\.2\.0 ){2,3}$/);
      expect(bad.marks()).toBe("1.2.0 good\n1.3.0 failed starter.no_answer\n");

      const fine = node("", { "1.2.0": {}, "1.3.0": { start: serves("1.3.0") } });
      cutAt(fine, cut);
      for (let count = 0; count < 3; count++) await fine.start();
      expect([fine.calls().at(-1), fine.marks()]).toEqual(["1.3.0 ", "1.3.0 good\n"]);
    },
  );

  test("a power cut during the check repeats the check", async () => {
    const it = node("", { "1.2.0": {}, "1.3.0": {} });
    const first = `[ -e "${it.folder}/cut" ] || { touch "${it.folder}/cut"; pkill -9 -s 0; }`;
    const hostd = join(it.folder, "versions/1.3.0/hostd");
    const script = fs.readFileSync(hostd, "utf8").replace("then exit 0;", `then ${first};`);
    fs.writeFileSync(hostd, script);
    await it.start();
    expect(fs.existsSync(join(it.data, "version-marks"))).toBe(false);
    await it.start();
    expect(it.calls()).toEqual(["1.3.0 self-test", "1.3.0 self-test", "1.3.0 "]);
  });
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

  it(
    "an update that fails goes back by itself, with the database from before it",
    async () => {
      const next = fs.realpathSync(process.env.HN_FAILING_BUNDLE ?? "");
      const scripted = await model({ answer: "The gym is at 15:30." });
      await systemctl("start", "homenode");
      await agentsCanStart();
      const program = async () => fs.readlinkSync(`/proc/${await show("MainPID")}/exe`);
      const before = await program();
      expect((await hn("rules", "add", "mine", "deny", "memory")).code).toBe(0);
      const rules = (await hn("rules")).out;
      expect(rules).toContain("mine");

      await must("sudo", join(import.meta.dir, "install.sh"), next);
      await systemctl("daemon-reload");
      expect(await program()).toBe(before);
      await systemctl("stop", "homenode");
      await systemctl("start", "homenode");
      // From here on nobody does anything.
      const failed = `update: version ${basename(next)} failed (store.rolled_back)`;
      await until("hostd says what failed", async () => {
        const { out } = await hn("status");
        return out.includes("hostd: running") && out.includes(failed);
      });
      await agentsCanStart();
      expect([await program(), await show("NRestarts")]).toEqual([before, "1"]);
      expect((await hn("rules")).out).toBe(rules);
      expect((await hn("ask", "When is the gym?")).out.trim()).toBe("The gym is at 15:30.");
      expect(scripted.requests.length).toBeGreaterThan(0);

      await systemctl("restart", "homenode");
      await agentsCanStart();
      expect([await program(), await show("NRestarts")]).toEqual([before, "0"]);
    },
    !process.env.HN_FAILING_BUNDLE,
  );
});
