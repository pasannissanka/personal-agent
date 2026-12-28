// The setup.exe on a clean machine (ADR-0054), for a standard user who is logged in. HN_INSTALLERS is a folder with the
// installer of a version and the one of the next. It makes users, so it runs only as an administrator on a machine
// that is thrown away.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import { join } from "node:path";
import { localRouting, serveModel } from "@hn/testkit";
import { installersIn } from "../test/installers";
import { testUsers } from "../test/windows";

const folder = process.env.HN_INSTALLERS;

describe.skipIf(process.platform !== "win32" || !folder)("the setup.exe", () => {
  const shared = "C:\\hn-installer";
  const users = testUsers(shared);
  const { OWNER, TASK, data, root, admin, as, until, processes, named, allGone, task } = users;
  const app = `C:\\Users\\${OWNER}\\AppData\\Local\\Home Node`;
  let older = "";
  let newer = "";
  let llm: Awaited<ReturnType<typeof serveModel>>;

  /** Runs a program as the user, with these arguments as they are, and gives its exit code. */
  async function run(file: string, args: string) {
    const { code, out } = await as(
      OWNER,
      `$run = Start-Process '${file}' '${args}' -PassThru; $null = $run.Handle; $run.WaitForExit(); exit $run.ExitCode`,
    );
    if (out.trim()) console.log(out);
    return code;
  }
  const install = (version: string) => run(join(shared, `${version}.exe`), "/S");
  const hn = (...args: string[]) => as(OWNER, `& '${root}\\hn.exe' ${args.join(" ")}`);
  const agentsCanStart = () =>
    until(
      "hn status says that agents can start",
      async () => (await hn("status")).out.includes("agents: can start here"),
      90_000,
    );
  const versions = () => fs.readdirSync(join(root, "versions")).sort();
  const hostd = async () => (await named("hostd.exe"))[0];
  const key = () => fs.readFileSync(join(data, "node.db.key"), "utf8");
  const entry = () =>
    as(
      OWNER,
      `(Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' | Where-Object DisplayName -eq 'Home Node').DisplayVersion`,
    );

  /** A test that shows what there is when it fails. */
  const it = (name: string, body: () => Promise<void>) =>
    test(name, async () => {
      try {
        await body();
      } catch (error) {
        const log = join(root, "hostd.log");
        const files = [root, app].map((dir) => fs.existsSync(dir) && fs.readdirSync(dir));
        console.log(files, fs.existsSync(log) && fs.readFileSync(log, "utf8"));
        console.log(
          await admin(`Get-ScheduledTask '${TASK}' | Out-String`, true),
          await processes(),
        );
        throw error;
      }
    }, 300_000);

  beforeAll(async () => {
    await users.create();
    const both = installersIn(folder ?? "");
    for (const { version, path } of Object.values(both)) {
      fs.copyFileSync(path, join(shared, `${version}.exe`));
    }
    [older, newer] = [both.older.version, both.newer.version];
    await users.logIn();
    llm = await serveModel({ answer: "The gym is at 15:30." });
    fs.mkdirSync(data, { recursive: true });
    fs.writeFileSync(join(data, "model-routing.json"), JSON.stringify(localRouting()));
    fs.writeFileSync(join(data, "settings.json"), JSON.stringify({ llamaServerPort: llm.port }));
    await admin(`icacls '${data}' /setowner ${OWNER} /t /q | Out-Null`);
  }, 300_000);
  afterAll(async () => {
    await llm?.stop();
    await users.remove();
  }, 120_000);

  it("puts the app and the node in place without an administrator, and hostd runs", async () => {
    expect(await install(older)).toBe(0);
    await agentsCanStart();
    expect((await hostd())?.path).toBe(join(root, "versions", older, "hostd.exe"));
    expect((await hn("ask", "'When is the gym?'")).out).toContain("The gym is at 15:30.");
    expect(fs.existsSync(join(app, "hn-desktop.exe"))).toBe(true);
    expect((await entry()).out.trim()).toBe(older);
  });

  it("a newer version goes beside the old one, and hostd goes on until its next start", async () => {
    const [old, before] = [await hostd(), key()];
    // Switched off, as the tray does it.
    await as(
      OWNER,
      `$task = Get-ScheduledTask '${TASK}'; $task.Triggers[0].Enabled = $false; $task | Set-ScheduledTask | Out-Null`,
    );
    // What the installer does in its window before an update: it removes the old app, in place.
    expect(await run(join(app, "uninstall.exe"), `/S _?=${app}`)).toBe(0);
    expect([versions(), (await hostd())?.id]).toEqual([[older], old?.id]);
    expect(await install(newer)).toBe(0);
    expect([versions(), (await hostd())?.id]).toEqual([[older, newer], old?.id]);
    expect((await entry()).out.trim()).toBe(newer);
    expect(await admin(`(Get-ScheduledTask '${TASK}').Triggers[0].Enabled`)).toBe("False");
    expect((await hn("stop")).code).toBe(0);
    await allGone();
    await until("the task is over", async () => (await task()) === "Ready 0");
    await as(OWNER, `Start-ScheduledTask '${TASK}'`);
    await agentsCanStart();
    expect((await hostd())?.path).toBe(join(root, "versions", newer, "hostd.exe"));
    expect(key()).toBe(before);
  });

  it("an older version is refused, and the newer one goes on", async () => {
    const old = await hostd();
    expect(await install(older)).not.toBe(0);
    expect([versions(), (await hostd())?.id]).toEqual([[older, newer], old?.id]);
    expect((await entry()).out.trim()).toBe(newer);
    await agentsCanStart();
  });

  it("removing it stops hostd, takes the programs away and keeps the data", async () => {
    const before = key();
    await run(join(app, "uninstall.exe"), "/S");
    // It goes on from a copy of itself, which this cannot wait for.
    await until(
      "the programs are gone",
      async () => ![root, app].some((dir) => fs.existsSync(dir)),
      90_000,
    );
    expect(await processes()).toEqual([]);
    expect(await admin(`@(Get-ScheduledTask '${TASK}' -ErrorAction SilentlyContinue).Count`)).toBe(
      "0",
    );
    expect((await entry()).out.trim()).toBe("");
    expect(key()).toBe(before);
    expect(fs.existsSync(join(data, "node.db"))).toBe(true);
  });
});
