// The image, started with compose.yaml as a user would. Runs only where HN_IMAGE names it, on a machine to throw away:
// with AppArmor the profile must be loaded, and in CI it must be there. docs/ops/docker.md lists the rights.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { localRouting, runProgram } from "@hn/testkit";

const image = process.env.HN_IMAGE ?? "";
const repo = join(import.meta.dir, "../../..");
const OURS = "Home Node: hn-jail";

interface Rule {
  names: string[];
  comment?: string;
}
const seccomp = JSON.parse(fs.readFileSync(join(import.meta.dir, "seccomp.json"), "utf8")) as {
  syscalls: Rule[];
};
const isOurs = (rule: Rule) => rule.comment === OURS;

test("C-08 the seccomp profile is Docker's own, and four calls more", () => {
  const theirs = { ...seccomp, syscalls: seccomp.syscalls.filter((rule) => !isOurs(rule)) };
  // moby/profiles, tag seccomp/v0.3.0, seccomp/default.json, without its white space.
  expect(createHash("sha256").update(JSON.stringify(theirs)).digest("hex")).toBe(
    "3e30a4b18c1cab37399d130ba2abfbaa15827f1db45c451253314c635f57907d",
  );
  const allow = { action: "SCMP_ACT_ALLOW", comment: OURS };
  // CLONE_NEWUSER. Any other namespace comes only together with it.
  const newUser = { index: 0, value: 0x10000000, valueTwo: 0x10000000, op: "SCMP_CMP_MASKED_EQ" };
  expect<object[]>(seccomp.syscalls.filter(isOurs)).toEqual([
    { names: ["clone"], args: [newUser], ...allow },
    { names: ["mount", "pivot_root", "umount2"], ...allow },
  ]);
});

test.skipIf(process.platform !== "linux")(
  "C-07 start.sh gives hostd no variable of Bun, or does not start it",
  async () => {
    const dir = fs.mkdtempSync(join(tmpdir(), "hn-docker-start-"));
    try {
      // A copy with a stand-in for hostd, and away from the cgroup of this machine.
      const script = fs.readFileSync(join(import.meta.dir, "start.sh"), "utf8");
      const copy = script
        .replace("/usr/lib/homenode/hostd", `${dir}/hostd`)
        .replace("/sys/fs/cgroup", `${dir}/cgroup`);
      expect(copy).not.toMatch(/\/usr\/lib\/homenode|\/sys\//);
      fs.writeFileSync(join(dir, "start"), copy);
      fs.writeFileSync(join(dir, "hostd"), "#!/bin/sh\n/usr/bin/env\n", { mode: 0o755 });
      const start = (PATH: string) => {
        const env = { PATH, KEPT: "1", BUN_OPTIONS: "--preload /nowhere.js", BUN_BE_BUN: "1" };
        return runProgram("/bin/sh", [join(dir, "start")], { cwd: dir, env });
      };
      const { code, out } = await start(process.env.PATH ?? "");
      expect([code, out]).toEqual([0, expect.stringContaining("KEPT=1")]);
      expect(out).not.toContain("BUN_");
      const without = await start(dir);
      expect([without.code, without.out]).toEqual([78, ""]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  },
);

describe.skipIf(!image)("the image", () => {
  const project = `hn-test-${process.pid}`;
  let dir = "";
  let hasAppArmor = false;
  let rights: string[] = [];

  async function docker(...args: string[]) {
    const { code, out, err } = await runProgram("docker", args, { cwd: import.meta.dir });
    return { code, out: out.trim(), err: err.trim() };
  }
  async function done(...args: string[]) {
    const { code, out, err } = await docker(...args);
    if (code !== 0) throw new Error(`docker ${args.join(" ")}: ${err}`);
    return out;
  }
  const compose = (...args: string[]) => {
    const files = ["-f", "compose.yaml", "-f", join(dir, "test.yaml")];
    return ["compose", "-p", project, ...files, ...args];
  };
  const inside = (...args: string[]) => docker(...compose("exec", "-T", "homenode", ...args));

  /** Starts hostd with these rights in place of those of compose.yaml, and waits until it answers. */
  async function start(securityOpt: string[], more: object = {}) {
    // JSON is YAML too, apart from the tag that replaces a list.
    const service = JSON.stringify({ image, restart: "no", ...more }).slice(1, -1);
    fs.writeFileSync(
      join(dir, "test.yaml"),
      `services: {"homenode": {${service}, "security_opt": !override ${JSON.stringify(securityOpt)}}}
secrets: {"hn-node-key": {"file": ${JSON.stringify(join(dir, "hn-node-key"))}}}\n`,
    );
    await done(...compose("up", "-d"));
    return await status();
  }
  async function status() {
    for (let i = 0; ; i++) {
      const { code, out, err } = await inside("hn", "status");
      if (code === 0) return out;
      if (i === 60) {
        const logs = await docker(...compose("logs"));
        throw new Error(`hostd does not answer: ${out} ${err}\n${logs.out}`);
      }
      await Bun.sleep(250);
    }
  }

  beforeAll(async () => {
    dir = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "hn-docker-")));
    fs.writeFileSync(join(dir, "hn-node-key"), randomBytes(32).toString("hex"), { mode: 0o400 });
    // Without sudo: root in a container gives the file to homenode.
    const chown = ["--user", "0", "--entrypoint", "/usr/bin/chown", image];
    await done("run", "--rm", "-v", `${dir}:/k`, ...chown, "10001:10001", "/k/hn-node-key");
    hasAppArmor = (await done("info", "-f", "{{.SecurityOptions}}")).includes("name=apparmor");
    if (process.env.CI) expect(hasAppArmor).toBe(true);
    const file = Bun.YAML.parse(fs.readFileSync(join(import.meta.dir, "compose.yaml"), "utf8")) as {
      services: { homenode: { security_opt: string[] } };
    };
    rights = file.services.homenode.security_opt.filter(
      (right) => hasAppArmor || !right.startsWith("apparmor="),
    );
  }, 60_000);
  afterEach(async () => {
    if (fs.existsSync(join(dir, "test.yaml"))) await done(...compose("down", "-v", "-t", "10"));
  }, 60_000);
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  test("C-21 holds no key, and no program that gives rights to its caller", async () => {
    const run = ["run", "--rm", "--user", "0", "--entrypoint", "/usr/bin/find", image];
    // Docker copies what the image holds in /data to the new volume, which is a file system of its own.
    expect(await done(...run, "/data", "-mindepth", "1")).toBe("");
    const keys = ["(", "-name", "hn-node-key", "-o", "-name", "*.key", ")"];
    expect(await done(...run, "/", "-xdev", "-type", "f", ...keys)).toBe("");
    const rights = ["/", "-xdev", "-type", "f", "-perm", "/6000", "-print"];
    expect(await done(...run, ...rights)).toBe("");
    // A file that a later layer deletes would still be in the image.
    const history = await done("history", "--no-trunc", "--format", "{{.CreatedBy}}", image);
    expect(history).not.toMatch(/hn-node-key|secret/i);
  }, 60_000);

  test("C-07 an agent answers from its jail, also after a restart", async () => {
    const mounts = ["-v", `${process.execPath}:/bun:ro`, "-v", `${repo}:/repo:ro`];
    const user = ["--user", `${process.getuid?.()}`, "--entrypoint", "/bun"];
    const model = `${project}-model`;
    // hostd then shares the network of this container. The port is all that it says.
    const serve = `import { serveModel } from "@hn/testkit";
      console.log((await serveModel({ answer: "The gym is at 15:30." })).port);`;
    await done(
      "run",
      "-d",
      "--name",
      model,
      ...mounts,
      ...user,
      "-w",
      "/repo/apps/desktop",
      image,
      "-e",
      serve,
    );
    try {
      let port = "";
      for (let i = 0; port === "" && i < 40; i++) {
        await Bun.sleep(250);
        port = await done("logs", model);
      }
      expect(port).toMatch(/^\d+$/);
      const more = {
        network_mode: `container:${model}`,
        environment: { HN_LLAMA_PORT: port, ROUTING: JSON.stringify(localRouting()) },
      };
      await start(rights, more);
      // hostd reads the routing when it starts.
      const write = 'printf %s "$ROUTING" > /data/model-routing.json';
      expect((await inside("/bin/sh", "-c", write)).code).toBe(0);
      for (const _ of [1, 2]) {
        await done(...compose("restart"));
        expect(await status()).toContain("agents: can start here");
        const { code, out, err } = await inside("hn", "ask", "When is the gym?");
        expect([code, out, err]).toEqual([0, "The gym is at 15:30.", expect.any(String)]);
      }
      // As homenode, without a capability, and alone in its cgroup.
      const hostd =
        "p=$(cat /sys/fs/cgroup/node/hostd/cgroup.procs); grep -E 'Uid|CapEff' /proc/$p/status";
      expect((await inside("/bin/sh", "-c", hostd)).out.split(/\s+/)).toEqual([
        "Uid:",
        ...Array(4).fill("10001"),
        "CapEff:",
        "0".repeat(16),
      ]);
      const id = await done(...compose("ps", "-q"));
      await done(...compose("stop"));
      expect(await done("inspect", "-f", "{{.State.ExitCode}} {{.State.OOMKilled}}", id)).toBe(
        "0 false",
      );
    } finally {
      console.log((await docker(...compose("logs", "--no-log-prefix"))).out);
      await docker("rm", "-f", model);
    }
  }, 120_000);

  test("C-07 only the jail can make a namespace", async () => {
    if (!hasAppArmor) return;
    await start(rights);
    const { code, err } = await inside(
      ..."/usr/bin/bwrap --unshare-user --ro-bind / / /usr/bin/true".split(" "),
    );
    expect(code).not.toBe(0);
    expect(err).toMatch(/namespace|Permission denied/);
  }, 60_000);

  test("starts an agent also under Docker's own init", async () => {
    expect(await start(rights, { init: true })).toContain("agents: can start here");
  }, 60_000);

  const less = (prefix: string, ...instead: string[]) => [
    ...rights.filter((right) => !right.startsWith(prefix)),
    ...instead,
  ];
  /** The profile without one of the calls that it adds. */
  function without(call: string) {
    const path = join(dir, `${call}.json`);
    const syscalls = seccomp.syscalls
      .map((rule) =>
        isOurs(rule) ? { ...rule, names: rule.names.filter((n) => n !== call) } : rule,
      )
      .filter(({ names }) => names.length > 0);
    fs.writeFileSync(path, JSON.stringify({ ...seccomp, syscalls }));
    return less("seccomp=", `seccomp=${path}`);
  }
  test.each<[string, () => string[], RegExp]>([
    ["a writable cgroup", () => less("writable-cgroups="), /launcher\.no_limits/],
    ["our seccomp profile", () => less("seccomp="), /\(jail\.userns_blocked\)/],
    ["clone", () => without("clone"), /\(jail\.userns_blocked\)/],
    ["mount", () => without("mount"), /\(jail\.userns_blocked\)/],
    ["pivot_root", () => without("pivot_root"), /\(jail\.userns_blocked\)/],
    ["umount2", () => without("umount2"), /\(jail\.userns_blocked\)/],
    ["our AppArmor profile", () => less("apparmor="), /\(jail\.userns_blocked\)/],
    // Not a right, and the reason why compose.yaml leaves it out: AppArmor could then not change to the profile of the jail.
    [
      "AppArmor changing profiles",
      () => [...rights, "no-new-privileges:true"],
      /launcher\.no_status/,
    ],
  ])(
    "C-07 without %s hostd runs, starts no agent and says why",
    async (name, options, code) => {
      if (name.includes("AppArmor") && !hasAppArmor) return;
      const said = await start(options());
      console.log(`without ${name}: ${said}`);
      expect(said).toContain("hostd: running");
      expect(said).toMatch(/agents: cannot start here \((.*)\)/);
      expect(said).toMatch(code);
    },
    60_000,
  );
});
