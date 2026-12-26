// The M1 demo: the shipped hostd and agentd under the real hn-jail. Like the boundary suite it runs only where
// HN_JAIL_BIN names the binary, and then needs HN_TEST_CGROUP. The model is a scripted stand-in for llama-server.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  compileProbe,
  localRouting,
  probeBoundary,
  probeOver,
  type RunProbe,
  runProgram,
  serveModel,
} from "@hn/testkit";
import { launch } from "../launcher";
import { connectLocal } from "../transport/index";

const jail = process.env.HN_JAIL_BIN ?? "";
const cgroup = process.env.HN_TEST_CGROUP ?? "";
const say = (step: string) => console.log(`\n[M1 demo] ${step}`);

/** The package's own `bun build`, so that the flags under test are the shipped ones. */
async function build(app: string, outfile: string) {
  const cwd = join(import.meta.dir, "../../..", app);
  const { scripts } = JSON.parse(fs.readFileSync(join(cwd, "package.json"), "utf8"));
  const steps = String(scripts.build).split(" && ");
  const command = steps.find((step) => step.startsWith("bun build")) ?? "";
  const [bun, ...flags] = command.split(" ");
  flags[flags.indexOf("--outfile") + 1] = outfile;
  expect(bun).toBe("bun");
  expect((await runProgram(process.execPath, flags, { cwd })).code).toBe(0);
}

test("C-07 the shipped hostd takes no settings from the folder it is started in", async () => {
  const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "hn-env-")));
  try {
    await build("host", join(root, "hostd"));
    // Without the flags of the build, Bun reads both files. The first could name another program as the jail.
    fs.writeFileSync(join(root, ".env"), `HN_DATA_DIR=${root}\n`);
    fs.writeFileSync(join(root, "bunfig.toml"), 'preload = ["./missing.ts"]\n');
    fs.writeFileSync(join(root, "node.db"), "");
    const home = join(root, "home");
    // Windows takes the home folder from USERPROFILE, and a child gets the real one when none is set. hostd would open
    // the user's own ~/.homenode. HN_DATA_DIR must stay unset: it would win over the .env file.
    const env = { HOME: home, USERPROFILE: home, HN_NODE_KEY_PLACE: "file" };
    const { code, err } = await runProgram(join(root, "hostd"), ["replay"], { cwd: root, env });
    expect([code, err]).toEqual([1, expect.stringContaining("cli.no_node")]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 60_000);

describe.skipIf(!jail)("M1 demo", () => {
  let root = "";
  let llm: Awaited<ReturnType<typeof serveModel>>;

  beforeAll(async () => {
    if (!cgroup) throw new Error("HN_TEST_CGROUP must name an empty cgroup v2 directory");
    fs.writeFileSync(join(cgroup, "cgroup.subtree_control"), "+memory +pids +cpu");
    root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "hn-demo-")));
    for (const dir of ["home", "data"]) fs.mkdirSync(join(root, dir), { mode: 0o700 });
    fs.writeFileSync(join(root, "data", "model-routing.json"), JSON.stringify(localRouting()));
    await build("host", join(root, "hostd"));
    await build("agentd", join(root, "agentd"));
    compileProbe(join(root, "probe"));
    llm = await serveModel();
  }, 120_000);
  afterAll(async () => {
    await llm?.stop();
    fs.rmSync(root, { recursive: true, force: true });
  });

  async function hostd(...args: string[]) {
    console.log(`$ hostd ${args.join(" ")}`);
    const env = {
      HOME: join(root, "home"),
      PATH: process.env.PATH ?? "",
      HN_DATA_DIR: join(root, "data"),
      HN_NODE_KEY_PLACE: "file",
      HN_LLAMA_PORT: String(llm.port),
      HN_JAIL_BIN: jail,
      HN_AGENTD_BIN: join(root, "agentd"),
      HN_CGROUP: cgroup,
    };
    const { code, out, err } = await runProgram(join(root, "hostd"), args, { env });
    console.log(out + err);
    return { code, out: out.trim() };
  }

  test("C-01 ask, replay, and an agentd that cannot open the database", async () => {
    say("1. ask: hostd runs, and its jailed agentd writes a memory entry and answers");
    let isOver = false;
    const served = hostd().finally(() => {
      isOver = true;
    });
    const stopHostd = async () => {
      const client = await connectLocal({ dataDir: join(root, "data") });
      await client.request("stop", {});
      client.close();
    };
    try {
      let status = await hostd("status");
      for (let i = 0; status.code !== 0 && !isOver && i < 100; i++) {
        await new Promise((done) => setTimeout(done, 100));
        status = await hostd("status");
      }
      expect(status.code).toBe(0);
      expect(status.out).toContain("agents: can start here");
      for (let i = 0; i < 2; i++) {
        const asked = await hostd("ask", ..."gym is at 15:30 on weekdays".split(" "));
        expect(asked).toEqual({ code: 0, out: "Noted." });
      }
    } finally {
      // Also after a failure, so that no hostd stays behind.
      if (!isOver) await stopHostd().catch(() => {});
    }
    expect((await served).code).toBe(0);

    say("2. replay: the log alone gives the same state, twice");
    const [first, second] = [await hostd("replay"), await hostd("replay")];
    expect(first.code).toBe(0);
    expect(first.out).toMatch(/^[0-9a-f]{64}$/);
    expect(second).toEqual(first);

    say("3. the jail: a child in agentd's place tries to open the database and its key");
    const dataDir = join(root, "data");
    const targets = ["node.db", "node.db.key"].map((name) => ({
      name,
      kind: "read" as const,
      path: join(dataDir, name),
    }));
    const probe = join(root, "probe");
    const control: RunProbe = async (args) => (await runProgram(probe, args)).out;
    const jailed: RunProbe = async (args) => {
      const options = { kind: "agentd" as const, exe: probe, jail, dataDir, cgroup };
      const child = await launch({ ...options, timeoutMs: 20_000 });
      try {
        return await probeOver(child, args);
      } finally {
        await child.stop();
      }
    };
    const rows = await probeBoundary({ control, jailed, targets, root });
    const ours = rows.filter((row) => targets.some((t) => t.name === row.name));
    console.table(ours);
    expect(ours.map((r) => [r.name, r.control, r.verdict])).toEqual(
      targets.map((t) => [t.name, "reached", "blocked"]),
    );
  }, 120_000);
});
