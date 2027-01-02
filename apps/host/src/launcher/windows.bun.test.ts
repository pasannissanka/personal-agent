// The launcher on Windows with the real hn-jail, up to `hn ask` with the shipped hostd and agentd. Runs only there, and
// where HN_JAIL_BIN names the binary: the `jail` CI job. What a child can reach is tested in crates/hn-jail.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { redact } from "@hn/log";
import { localRouting, readFixtureJson, runProgram, serveModel } from "@hn/testkit";
import { connectLocal } from "../transport/index";
import { childrenUp, type LaunchedChild, launch, launchServer, type ServerOptions } from "./index";
import { removeDirectory } from "./places";
import { IS_WINDOWS } from "./windows";

const jail = process.env.HN_JAIL_BIN ?? "";
const apps = join(import.meta.dir, "../../..");
const fixtures = join(import.meta.dir, "../../fixtures/launcher");

async function until(done: () => boolean) {
  for (let i = 0; i < 500 && !done(); i++) await Bun.sleep(20);
  expect(done()).toBe(true);
}
/** Whether a program of this name runs. */
const isUp = (name: string) =>
  spawnSync("tasklist", ["/FI", `IMAGENAME eq ${name}`, "/NH"], {
    encoding: "utf8",
  }).stdout.includes(name);
function bunBuild(flags: string[], cwd = apps) {
  const built = spawnSync(process.execPath, flags, { cwd, encoding: "utf8" });
  expect(built.stderr + built.status).toEndWith("0");
}
/** The app's own `bun build`, so that the flags under test are the shipped ones. */
function buildApp(app: string, outfile: string) {
  const cwd = join(apps, app);
  const { scripts } = JSON.parse(fs.readFileSync(join(cwd, "package.json"), "utf8"));
  const steps = String(scripts.build).split(" && ");
  const flags = (steps.find((step) => step.startsWith("bun build")) ?? "").split(" ").slice(1);
  flags[flags.indexOf("--outfile") + 1] = outfile;
  bunBuild(flags, cwd);
}

describe.skipIf(!IS_WINDOWS || !jail)("launcher with the real hn-jail on Windows", () => {
  let root = "";
  let files = ""; // of the server
  let child: LaunchedChild | undefined;

  beforeAll(() => {
    root = fs.realpathSync.native(fs.mkdtempSync(join(tmpdir(), "hn-win-")));
    files = join(root, "files");
    fs.mkdirSync(files);
    fs.writeFileSync(join(files, "data"), "synthetic file of the server");
    bunBuild([
      "build",
      "--compile",
      join(fixtures, "mcp-server.ts"),
      "--outfile",
      join(files, "hn-server.exe"),
    ]);
    buildApp("agentd", join(root, "agentd.exe"));
    buildApp("host", join(root, "hostd.exe"));
    // A built hostd starts only the programs beside it.
    fs.copyFileSync(jail, join(root, "hn-jail.exe"));
  }, 120_000);
  afterEach(async () => {
    await child?.stop();
    await child?.exited;
    child = undefined;
  });
  // Windows can hold on to the files of a program that has just ended, and Bun does not retry by itself.
  afterAll(async () => {
    while (!removeDirectory(root, 0)) await Bun.sleep(100);
  }, 20_000);

  function dataDirOf(name: string) {
    const dataDir = join(root, name);
    fs.mkdirSync(dataDir);
    return dataDir;
  }
  const common = (name: string) => ({ jail, dataDir: dataDirOf(name), timeoutMs: 30_000 });
  /** The one child that the records of a data directory name. */
  function recorded(dataDir: string): { root: string } {
    const children = join(dataDir, "children");
    const names = fs.readdirSync(children);
    expect(names).toHaveLength(1);
    return JSON.parse(fs.readFileSync(join(children, names[0] ?? ""), "utf8"));
  }

  async function startServer(name: string, change: Partial<ServerOptions["manifest"]> = {}) {
    const given = common(name);
    const server = await launchServer({
      ...given,
      exe: "$SELF/hn-server",
      args: ["$SELF"],
      files,
      manifest: {
        kind: "mcp-stdio",
        sandbox: "os",
        data_out: "shareable",
        fs: { read: ["$SELF"], write: ["$TMP"] },
        network: { allow: ["api.notes.example.test:443"] },
        secrets: [{ env: "NOTES_TOKEN", vault: "notes/oauth" }],
        limits: { mem_mb: 512, pids: 4, cpu_s: 10, call_timeout_s: 30 },
        ...change,
      },
      secrets: { NOTES_TOKEN: redact("synthetic-notes-token") },
    });
    child = server;
    let text = "";
    server.stdout.on("data", (chunk) => {
      text += String(chunk);
    });
    const ask = (message: object) => server.stdin.write(`${JSON.stringify(message)}\n`);
    return { server, ask, said: () => text, dataDir: given.dataDir };
  }

  test("C-06 C-09 the shipped agentd serves its pipe, and nothing is left of it", async () => {
    const given = common("agentd-data");
    child = await launch({ ...given, kind: "agentd", exe: join(root, "agentd") });
    const { socket, stop, exited } = child;
    if (!socket) throw new Error("agentd has a socket");
    let text = "";
    socket.on("data", (chunk) => {
      text += String(chunk);
    });
    socket.write(
      `${JSON.stringify(readFixtureJson("ipc-host-request/v2/valid/run-start.json"))}\n`,
    );
    await until(() => text.split("\n").length > 2);
    expect(text).toContain('"status":"ack"');
    expect(text).toContain('"method":"model.call"');
    const made = recorded(given.dataDir).root;
    expect(isUp("agentd.exe")).toBe(true);
    // What a child can leave in its directory: a way to other files, and a file that cannot be deleted as it is.
    const other = join(root, "other");
    fs.mkdirSync(other);
    fs.writeFileSync(join(other, "file"), "stays");
    fs.symlinkSync(other, join(made, "tmp", "link"), "junction");
    fs.writeFileSync(join(made, "tmp", "locked"), "", { mode: 0o444 });
    await stop();
    expect(await exited).toEqual({ removed: true });
    await until(() => !isUp("agentd.exe"));
    expect(fs.existsSync(made)).toBe(false);
    expect(fs.readFileSync(join(other, "file"), "utf8")).toBe("stays");
    expect(fs.readdirSync(join(given.dataDir, "children"))).toEqual([]);
  }, 60_000);

  test("C-06 a directory that a child has locked is removed or stays on record, and the next child starts", async () => {
    const given = { ...common("locked"), kind: "agentd" as const, exe: join(root, "agentd") };
    const first = await launch(given);
    const made = recorded(given.dataDir).root;
    const locked = join(made, "tmp", "locked");
    fs.mkdirSync(locked);
    fs.writeFileSync(join(locked, "file"), "x");
    const icacls = (...args: string[]) => expect(spawnSync("icacls", args).status).toBe(0);
    icacls(locked, "/inheritance:r");
    await first.stop();
    // An administrator, as on the CI runner, can delete it. Another user cannot.
    const { removed } = await first.exited;
    expect(fs.existsSync(made)).toBe(!removed);
    expect(fs.readdirSync(join(given.dataDir, "children"))).toHaveLength(removed ? 0 : 1);
    child = await launch(given);
    if (removed) return;
    icacls(locked, "/reset");
    fs.rmSync(made, { recursive: true });
  }, 60_000);

  test("C-09 C-21 a stdio server has pipes, its secret and its files", async () => {
    const { server, ask, said } = await startServer("server");
    const echo = "p".repeat(2_000_000); // more than any buffer on the way holds
    const answer = await server.call(async () => {
      ask({ echo });
      await until(() => said().includes("\n"));
      return JSON.parse(said());
    });
    expect(answer).toEqual({
      echo,
      stdio: ["fifo", "fifo"],
      secret: "synthetic-notes-token",
      file: "synthetic file of the server",
    });
    expect(server.socket).not.toBeNull();
    server.stdin.end();
    expect(await server.exited).toEqual({ removed: true });
  }, 60_000);

  test("C-04 C-19 a server is beside every run while it is up, with what it may have", async () => {
    expect(childrenUp?.size).toBe(0);
    // It may receive less than its answers hold: the marks are the class of what it has (ADR-0057).
    const classes = { data_in: ["shareable"], data_out: "pseudonymizable" as const };
    const { server } = await startServer("beside", classes);
    expect(childrenUp?.marks).toEqual({ mark: "pseudonymizable", untrusted: true });
    await server.stop();
    expect(await server.exited).toEqual({ removed: true });
    expect(childrenUp?.size).toBe(0);
  });

  test.each([
    ["is in use", 999_999],
    ["has an owner whose pid is in use again", process.pid],
  ])(
    "C-04 C-19 what an earlier hostd left and %s marks every run",
    async (why, pid) => {
      const given = {
        ...common(`stained ${pid}`),
        kind: "agentd" as const,
        exe: join(root, "agentd"),
      };
      const name = `hn-${pid.toString(16)}`;
      const left = join(root, name);
      fs.mkdirSync(left);
      fs.writeFileSync(join(left, "file"), "x");
      fs.mkdirSync(join(given.dataDir, "children"));
      const record = { root: left, group: null, owner: { pid, start: null } };
      fs.writeFileSync(join(given.dataDir, "children", name), JSON.stringify(record));
      const code = `
      // Windows removes no directory that a program works in.
      if (${why === "is in use"}) process.chdir(${JSON.stringify(left)});
      console.log("ready");
      setInterval(() => {}, 1000);`;
      const holder = spawn(process.execPath, ["-e", code], { stdio: ["ignore", "pipe", "ignore"] });
      try {
        await new Promise((resolve) => holder.stdout.once("data", resolve));
        // In a process of its own, because the marks stay as long as hostd.
        const hostd = `
        const { childrenUp, launch } = await import(${JSON.stringify(join(import.meta.dir, "index.ts"))});
        const child = await launch(${JSON.stringify(given)});
        console.log(JSON.stringify(childrenUp.marks));
        await child.stop();
        await child.exited;
        console.log(JSON.stringify(childrenUp.marks));
        process.exit(0);`;
        const run = Bun.spawn([process.execPath, "-e", hostd], { stdout: "pipe", stderr: "pipe" });
        const said = (await new Response(run.stdout).text()).trim().split("\n");
        const marks = { mark: "local_only", untrusted: true };
        expect([said, await new Response(run.stderr).text()]).toEqual([
          [marks, marks].map((it) => JSON.stringify(it)),
          "",
        ]);
      } finally {
        const gone = new Promise((resolve) => holder.once("exit", resolve));
        holder.kill();
        await gone;
      }
    },
    60_000,
  );

  test("C-08 a manifest takes the server's files and its socket away", async () => {
    const narrow = { fs: { read: [], write: [] }, network: { allow: [] } };
    const { server, ask, said } = await startServer("narrow", narrow);
    expect(server.socket).toBeNull();
    // Reading its file throws, and ends it without an answer.
    ask({ echo: "x" });
    await server.exited;
    expect(said()).toBe("");
  }, 60_000);

  test.each([
    ["launcher.call_cpu", { cpu_s: 1, call_timeout_s: 30 }],
    ["launcher.call_timeout", { cpu_s: 30, call_timeout_s: 1 }],
  ])(
    "C-08 a call that uses the processor for ever ends with %s",
    async (code, limits) => {
      const change = { limits: { mem_mb: 512, pids: 4, ...limits } };
      const { server, ask } = await startServer(code, change);
      const spun = server.call(() => {
        ask({ spin: true });
        return new Promise<never>(() => {});
      });
      await expect(spun).rejects.toMatchObject({ code });
      expect(await server.exited).toEqual({ removed: true });
      await until(() => !isUp("hn-server.exe"));
    },
    60_000,
  );

  test("C-07 without hn-jail nothing starts, and nothing is left", async () => {
    const given = { ...common("no-jail"), jail: join(root, "missing") };
    const started = launch({ ...given, kind: "agentd", exe: join(root, "agentd") });
    await expect(started).rejects.toMatchObject({ code: "launcher.no_status" });
    expect(fs.readdirSync(join(given.dataDir, "children"))).toEqual([]);
  }, 30_000);

  test("C-06 a killed hostd leaves no child, and the next launch removes what it left", async () => {
    const given = { ...common("crash"), kind: "agentd" as const, exe: join(root, "agentd") };
    const host = spawn(process.execPath, [join(fixtures, "hostd.ts"), JSON.stringify(given)], {
      stdio: ["pipe", "pipe", "inherit"],
    });
    let said = "";
    host.stdout.on("data", (chunk) => {
      said += String(chunk);
    });
    host.stdin.write("go\n");
    await until(() => said.includes("\n"));
    expect(JSON.parse(said)).toEqual({ started: true });
    const left = recorded(given.dataDir).root;
    host.kill("SIGKILL");
    await until(() => !isUp("agentd.exe"));
    expect(fs.existsSync(left)).toBe(true);
    child = await launch(given);
    expect(fs.existsSync(left)).toBe(false);
  }, 60_000);

  test("C-06 hn ask answers, with agentd in the jail", async () => {
    const dataDir = dataDirOf("node");
    fs.writeFileSync(join(dataDir, "model-routing.json"), JSON.stringify(localRouting()));
    const llm = await serveModel();
    const env = {
      ...(process.env as Record<string, string>),
      USERPROFILE: root,
      HN_DATA_DIR: dataDir,
      HN_NODE_KEY_PLACE: "file",
      HN_LLAMA_PORT: String(llm.port),
      HN_JAIL_BIN: "", // CI sets it, and hostd would refuse it
    };
    const hostd = (...args: string[]) => runProgram(join(root, "hostd.exe"), args, { env });
    let isOver = false;
    const served = hostd().finally(() => {
      isOver = true;
    });
    try {
      let status = await hostd("status");
      for (let i = 0; status.code !== 0 && !isOver && i < 100; i++) {
        await Bun.sleep(100);
        status = await hostd("status");
      }
      if (isOver) throw new Error(`hostd ended: ${JSON.stringify(await served)}`);
      expect(status.out).toContain("agents: can start here");
      const asked = await hostd("ask", ..."gym is at 15:30 on weekdays".split(" "));
      expect(asked).toMatchObject({ code: 0, out: expect.stringContaining("Noted.") });
    } finally {
      if (!isOver) {
        const client = await connectLocal({ dataDir });
        await client.request("stop", {});
        client.close();
      }
      await llm.stop();
    }
    expect((await served).code).toBe(0);
    expect(fs.readdirSync(join(dataDir, "children"))).toEqual([]);
  }, 120_000);
});
