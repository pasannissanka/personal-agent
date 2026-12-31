// The bundle from build.sh, moved to an empty folder and started there. Runs only where HN_BUNDLE names it. With
// HN_TEST_CGROUP, an empty cgroup v2 directory, an agent also answers from the real jail.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import * as fs from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, sep } from "node:path";
import { text } from "node:stream/consumers";
import { localRouting, runProgram, serveModel } from "@hn/testkit";
import { differences, type Manifest } from "./manifest";

const bundle = process.env.HN_BUNDLE ?? "";
const cgroup = process.env.HN_TEST_CGROUP ?? "";
const isWindows = process.platform === "win32";

describe.skipIf(!bundle)("the bundle", () => {
  let root = "";
  let node = "";
  let env: Record<string, string> = {};
  let starts = 0;
  const manifest = () =>
    JSON.parse(fs.readFileSync(join(node, "manifest.json"), "utf8")) as Manifest;
  // No shell: on Windows `hn` is a script that starts this program with the same arguments.
  const hn = (...args: string[]) =>
    runProgram(join(node, isWindows ? "hostd.exe" : "hn"), args, { cwd: root, env });

  beforeAll(() => {
    root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "hn-node-")));
    node = join(root, "node");
    fs.cpSync(bundle, node, { recursive: true, verbatimSymlinks: true });
    for (const dir of ["home", "data", "keys"]) fs.mkdirSync(join(root, dir), { mode: 0o700 });
    const home = join(root, "home");
    env = { HOME: home, USERPROFILE: home, HN_DATA_DIR: join(root, "data") };
    if (isWindows) {
      for (const name of ["SystemRoot", "LOCALAPPDATA", "APPDATA", "TEMP"]) {
        env[name] = process.env[name] ?? "";
      }
    } else {
      // A runner has no keychain. This is how systemd gives hostd a key (ADR-0037).
      fs.writeFileSync(join(root, "keys", "hn-node-key"), "5a".repeat(32), { mode: 0o400 });
      env.CREDENTIALS_DIRECTORY = join(root, "keys");
    }
  }, 60_000); // a copy of some 400 MB
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }), 60_000);

  /** Runs hostd while `work` does, in a cgroup of its own when there is one. */
  async function serving(work: () => Promise<void>, more: Record<string, string> = {}) {
    const program = join(node, isWindows ? "hostd.exe" : "hostd");
    const own = join(cgroup, `node${++starts}`);
    if (cgroup) {
      fs.writeFileSync(join(cgroup, "cgroup.subtree_control"), "+memory +pids +cpu");
      fs.mkdirSync(own);
    }
    const join_ = 'echo $$ > "$0/cgroup.procs" && exec "$@"';
    const [file, args] = cgroup ? ["/bin/sh", ["-c", join_, own, program]] : [program, []];
    const child = spawn(file, args, {
      cwd: root,
      env: { ...env, ...more },
      stdio: ["ignore", "ignore", "pipe"],
    });
    const err = text(child.stderr);
    const ended = once(child, "close");
    try {
      let status = await hn("status");
      for (let i = 0; status.code !== 0 && child.exitCode === null && i < 100; i++) {
        await Bun.sleep(100);
        status = await hn("status");
      }
      if (status.code !== 0) child.kill();
      expect([status.code, status.err]).toEqual([0, ""]);
      await work();
    } finally {
      child.kill();
      await ended;
      console.log(await err);
    }
  }

  test("is whole, unsigned, and has every program", () => {
    const { files, build, solver } = manifest();
    expect(differences(node, manifest())).toEqual([]);
    expect(build).toBe("unsigned test build");
    expect(solver).toBe(process.platform === "linux" ? "cp-sat" : "skeleton");
    const paths = files.map(({ path }) => path);
    const programs = ["agentd", "engined", "hn-jail", "hostd"];
    const expected = isWindows
      ? [...programs.map((p) => `${p}.exe`), "hn.cmd"]
      : [...programs, "hn"];
    expect(paths).toEqual(expect.arrayContaining([...expected, "licences/index.txt", "LICENSE"]));
  }, 60_000);

  test("C-21 no program holds a path of the machine that built it", () => {
    const cargo = process.env.CARGO_HOME ?? join(homedir(), ".cargo");
    const places = [cargo, join(import.meta.dir, "../../..")];
    for (const name of ["agentd", "engined", "hn-jail", "hostd"]) {
      const program = fs.readFileSync(join(node, isWindows ? `${name}.exe` : name));
      const held = places.filter((place) => program.includes(`${place}${sep}`));
      expect([name, ...held]).toEqual([name]);
    }
  }, 60_000);

  test("engined answers with the solver that the manifest names", async () => {
    const request = {
      engine: "schedule",
      seed: 1,
      horizon: 60,
      fixed: [],
      tasks: [
        {
          id: "t1",
          minutes: 30,
          windows: [{ start: 0, minutes: 60 }],
          required: true,
          priority: 1,
        },
      ],
      rules: [],
    };
    const child = spawn(join(node, isWindows ? "engined.exe" : "engined"), { env: {} });
    child.stdin.end(JSON.stringify(request));
    const answer = JSON.parse(await text(child.stdout));
    expect(answer).toMatchObject({ status: "solved" });
  });

  test("hostd starts with nothing set but the data directory, and finds its programs", async () => {
    await serving(async () => {
      const { out } = await hn("status");
      console.log(out);
      // Without a cgroup of its own hostd starts no agent and says so. It must not be for a missing program.
      expect(out).toContain(cgroup ? "agents: can start here" : "agents:");
      expect(out).not.toMatch(/ENOENT|not found|no such file/i);
    });
  }, 60_000);

  test.each(["HN_JAIL_BIN", "HN_AGENTD_BIN", "HN_ENGINED_BIN"])(
    "C-07 hostd does not start with %s, and names it",
    async (name) => {
      const data = join(root, `data-${name}`);
      fs.mkdirSync(data, { mode: 0o700 });
      const program = join(node, isWindows ? "hostd.exe" : "hostd");
      // Its own program: the variable alone is enough.
      const more = { HN_DATA_DIR: data, [name]: join(node, "hn-jail") };
      const { code, err } = await runProgram(program, [], { cwd: root, env: { ...env, ...more } });
      expect([code, err.trim()]).toEqual([78, expect.stringContaining(name)]);
      expect(fs.readdirSync(data)).toEqual([]);
    },
    60_000,
  );

  test.skipIf(!cgroup)(
    "C-07 an agent answers from the jail of the bundle",
    async () => {
      const llm = await serveModel({ answer: "The gym is at 15:30." });
      fs.writeFileSync(join(root, "data", "model-routing.json"), JSON.stringify(localRouting()));
      try {
        await serving(
          async () => {
            const { code, out, err } = await hn("ask", "When is the gym?");
            expect([code, out.trim(), err]).toEqual([
              0,
              "The gym is at 15:30.",
              expect.any(String),
            ]);
            expect(llm.requests.length).toBeGreaterThan(0);
          },
          { HN_LLAMA_PORT: String(llm.port) },
        );
      } finally {
        await llm.stop();
      }
    },
    60_000,
  );
});
