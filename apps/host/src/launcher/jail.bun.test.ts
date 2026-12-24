import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { type LaunchedChild, launch } from "./index";

const jail = process.env.HN_JAIL_BIN;
const probe = join(import.meta.dir, "../../fixtures/launcher/jail-probe.ts");

// Needs the real hn-jail and a kernel it accepts, so it runs only where HN_JAIL_BIN names the binary:
// CI's Linux jail job.
describe.skipIf(!jail)("launcher with the real hn-jail", () => {
  let root = "";
  let child: LaunchedChild | undefined;
  const credentials = process.env.CREDENTIALS_DIRECTORY;

  beforeAll(() => {
    root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "hn-jail-probe-")));
    const out = join(root, "agentd");
    const built = Bun.spawnSync([process.execPath, "build", "--compile", probe, "--outfile", out]);
    expect(built.exitCode).toBe(0);
  }, 60_000);
  afterAll(async () => {
    child?.stop();
    await child?.exited;
    if (credentials === undefined) delete process.env.CREDENTIALS_DIRECTORY;
    else process.env.CREDENTIALS_DIRECTORY = credentials;
    fs.rmSync(root, { recursive: true, force: true });
  });

  test("C-01 agentd cannot open the database or keychain", async () => {
    const dataDir = join(root, "data");
    const secrets = join(root, "credentials");
    for (const dir of [dataDir, secrets]) fs.mkdirSync(dir);
    const canaries = [
      join(dataDir, "node.db"),
      join(dataDir, "node.db.key"),
      join(dataDir, "node.db.key.draft"),
      join(secrets, "node-key"),
    ];
    for (const file of canaries) fs.writeFileSync(file, "zz-synthetic-canary");
    process.env.CREDENTIALS_DIRECTORY = secrets;
    const exe = join(root, "agentd");
    child = await launch({ kind: "agentd", jail: jail ?? "", exe, dataDir, timeoutMs: 20_000 });

    const socket = child.socket;
    if (!socket) throw new Error("agentd has a socket");
    let text = "";
    socket.on("data", (chunk) => {
      text += String(chunk);
    });
    const line = async (n: number) => {
      for (let i = 0; i < 1000 && text.split("\n").length <= n + 1; i++) await Bun.sleep(10);
      return JSON.parse(text.split("\n")[n] ?? "");
    };
    expect(await line(0)).toEqual({ bun: Bun.version });
    // Its own binary is the control: the probe can tell a readable path from an unreadable one.
    const paths = [exe, ...canaries, "/run/secrets", secrets, homedir()];
    socket.write(`${JSON.stringify({ paths })}\n`);
    expect(await line(1)).toEqual({ readable: [exe] });

    // C-06: stop() reaches the child although hn-jail gave it a session of its own.
    const running = () =>
      fs.readdirSync("/proc").filter((pid) => {
        try {
          return /^\d+$/.test(pid) && fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").includes(exe);
        } catch {
          return false; // it ended while we looked
        }
      });
    expect(running()).not.toEqual([]);
    child.stop();
    await child.exited;
    for (let i = 0; i < 300 && running().length > 0; i++) await Bun.sleep(10);
    expect(running()).toEqual([]);
  }, 30_000);
});
