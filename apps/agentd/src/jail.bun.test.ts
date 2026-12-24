import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import pkg from "../package.json";

const jail = process.env.HN_JAIL_BIN;
const main = join(import.meta.dir, "main.ts");
const dev = { HN_DEV_UNJAILED: "1" };
const children: ChildProcess[] = [];
afterEach(() => {
  for (const child of children.splice(0)) child.kill("SIGKILL");
});

/**
 * A process with nothing in its environment but `env`. Descriptor 3 is for hn-jail, 4 is the host socket, and 5 the
 * `cgroup.procs` that hn-jail joins.
 */
function start(
  file: string,
  args: string[],
  env: Record<string, string>,
  socket = true,
  group: number[] = [],
) {
  const pipes = socket ? ["pipe" as const] : [];
  const stdio = ["ignore", "pipe", "pipe", "pipe", ...pipes, ...group] as const;
  const child = spawn(file, args, { cwd: "/", env, stdio: [...stdio] });
  children.push(child);
  const output = { out: "", err: "", status: "", socket: "" };
  const streams = [child.stdout, child.stderr, child.stdio[3], child.stdio[4]] as (Duplex | null)[];
  (["out", "err", "status", "socket"] as const).forEach((name, i) => {
    streams[i]?.on("data", (chunk) => {
      output[name] += String(chunk);
    });
    streams[i]?.on("error", () => {});
  });
  const code = new Promise<number | null>((resolve) => child.on("close", resolve));
  return { child, output, code, socket: child.stdio[4] as Duplex };
}

/** Sends run.start and gives what came back: a line, or all there was when the process ended. */
async function runStart({ socket, output, child }: ReturnType<typeof start>) {
  const params = {
    handle: "rh_test-handle-0000000000001",
    run_id: "01JD0000000000000000000001",
    agent: "day_planner",
    tier: "small",
    tools: [],
    brief: "Synthetic brief.",
  };
  socket.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "run.start", params })}\n`);
  await new Promise((resolve) => {
    socket.on("data", () => output.socket.includes("\n") && resolve(undefined));
    child.on("close", resolve);
  });
  return output.socket;
}

describe("agentd started bare", () => {
  test.each<[string, Record<string, string>, boolean, string]>([
    ["C-07 without a jail", {}, true, "agentd.unjailed"],
    ["C-07 with the flag in CI", { ...dev, CI: "true" }, true, "agentd.unjailed_in_ci"],
    ["C-01 with a secret variable", { ...dev, GITHUB_TOKEN: "zz-canary" }, true, "GITHUB_TOKEN"],
    ["with the flag and no descriptor 4", dev, false, "host.closed"],
  ])("%s it exits with an error", async (_what, env, socket, said) => {
    const { output, code } = start(process.execPath, [main], env, socket);
    expect(await code).toBeGreaterThan(0);
    expect(output.err).toContain(said);
    if (env.GITHUB_TOKEN) expect(output.err).toContain("agentd.secret_in_env");
    expect(output.out + output.err).not.toContain("zz-canary");
  });

  test("C-07 with HN_DEV_UNJAILED=1 it says so, serves descriptor 4 and ends with the host", async () => {
    const agentd = start(process.execPath, [main], dev);
    expect(await runStart(agentd)).toContain("IPC_UNKNOWN_METHOD");
    expect(agentd.output.out + agentd.output.err).toMatch(/without a sandbox/i);
    agentd.socket.end();
    expect(await agentd.code).toBe(0);
  });
});

// Runs only where HN_JAIL_BIN names the binary, and needs HN_TEST_CGROUP, a cgroup v2 directory. No CI job sets it for agentd yet, so this is run by hand (WS03-P1-07).
describe.skipIf(!jail)("the built agentd and the real hn-jail", () => {
  let root = "";
  let exe = "";

  beforeAll(() => {
    root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "hn-agentd-")));
    exe = join(root, "agentd");
    for (const dir of ["self", "tmp"]) fs.mkdirSync(join(root, dir), { mode: 0o700 });
    // The package's own build, so that the flags under test are the shipped ones.
    const flags = String((pkg.scripts as Record<string, string>).build)
      .split(" ")
      .slice(1);
    flags[flags.indexOf("--outfile") + 1] = exe;
    const cwd = join(import.meta.dir, "..");
    expect(spawnSync(process.execPath, flags, { cwd }).status).toBe(0);
  }, 60_000);
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  test("C-06 starts under hn-jail, serves its socket and ends with it", async () => {
    const dirs = [join(root, "self"), join(root, "tmp"), fs.realpathSync(homedir())];
    const group = fs.openSync(join(process.env.HN_TEST_CGROUP ?? "", "cgroup.procs"), "w");
    const agentd = start(jail ?? "", ["run", "agentd", exe, ...dirs, "--"], {}, true, [group]);
    fs.closeSync(group);
    expect(await runStart(agentd)).toContain("IPC_UNKNOWN_METHOD");
    expect(agentd.output.status).toBe('{"status":"started"}\n');
    agentd.socket.end();
    expect(await agentd.code).toBe(0);
  }, 30_000);

  test("C-07 the same binary refuses to start without hn-jail", async () => {
    const { output, code } = start(exe, [], {});
    expect(await code).not.toBe(0);
    expect(output.err).toContain("agentd.unjailed");
  }, 30_000);
});
