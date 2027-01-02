// The task as install.ps1 leaves it, for a standard user who logs in (ADR-0054). It makes two users and logs one in over
// RDP to this machine, so it runs only with HN_SERVICE_TEST=1, as an administrator, on a machine that is thrown away.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import { basename, join } from "node:path";
import { localRouting, serveModel } from "@hn/testkit";
import { testUsers } from "../../test/windows";

const isOn = process.platform === "win32" && process.env.HN_SERVICE_TEST === "1";

describe.skipIf(!isOn)("the installed task", () => {
  const shared = "C:\\hn-service";
  const users = testUsers(shared);
  const { OWNER, OTHER, TASK, data, root, admin, as, until, processes, named, allGone, task } =
    users;
  const { logIn, logOut, session } = users;
  const log = join(root, "hostd.log");
  let llm: Awaited<ReturnType<typeof serveModel>> | undefined;

  // Bun would run this script before our code, or in its place. Forward slashes: it splits BUN_OPTIONS at spaces.
  const slashed = shared.replaceAll("\\", "/");
  const [script, mark] = [`${slashed}/mark.js`, `${slashed}/mark`];
  const bun = { BUN_OPTIONS: `--preload ${script}`, BUN_BE_BUN: "1" };
  const inShell = Object.entries(bun)
    .map(([name, value]) => `$env:${name} = '${value}'`)
    .join("; ");
  const hn = (...args: string[]) => as(OWNER, `${inShell}; & '${root}\\hn.exe' ${args.join(" ")}`);

  const agentsCanStart = () =>
    until(
      "hn status says that agents can start",
      async () => (await hn("status")).out.includes("agents: can start here"),
      90_000,
    );
  const start = () => as(OWNER, `Start-ScheduledTask '${TASK}'`);
  const logged = () => fs.readFileSync(log, "utf8");
  const countOf = (text: string, word: string) => text.split(word).length - 1;

  /** A model for the next start of hostd, which reads the settings only then. */
  async function model(script: Parameters<typeof serveModel>[0]) {
    llm = await serveModel(script);
    fs.writeFileSync(join(data, "settings.json"), JSON.stringify({ llamaServerPort: llm.port }));
    return llm;
  }

  /** Leaves an `hn ask` running whose model stays silent, so that its agent lives. */
  async function waitingAgent() {
    const silent = await model({ silent: true });
    await start();
    await agentsCanStart();
    const asking = hn("ask", "'When is the gym?'");
    await until("the agent asks the model", async () => silent.requests.length > 0);
    expect((await named("agentd.exe")).length).toBe(1);
    expect((await named("hn-jail.exe")).length).toBeGreaterThan(0);
    // In an object, because an async function waits for a promise that it returns.
    return { asking };
  }

  /** A test that shows what the log and the task say when it fails. */
  const it = (name: string, body: () => Promise<void>, skip = false) =>
    test.skipIf(skip)(
      name,
      async () => {
        try {
          await body();
        } catch (error) {
          console.log(fs.existsSync(log) ? logged() : "no log", await task(), await processes());
          throw error;
        }
      },
      150_000,
    );

  beforeAll(async () => {
    await users.create();
    fs.writeFileSync(script, `require("node:fs").appendFileSync(${JSON.stringify(mark)}, "ran");`);
    // As variables of the user, so that the task and its hostd get them at each logon.
    for (const [name, value] of Object.entries(bun)) {
      const set = `[Environment]::SetEnvironmentVariable('${name}', '${value}', 'User')`;
      expect((await as(OWNER, set)).code).toBe(0);
    }
    const { version } = await Bun.file(join(import.meta.dir, "../../package.json")).json();
    fs.cpSync(process.env.HN_BUNDLE ?? "", join(shared, version), { recursive: true });
    for (const program of ["hn-starter.exe", "hn.exe"]) {
      fs.copyFileSync(join(process.env.HN_PROGRAMS ?? "", program), join(shared, program));
    }
    fs.copyFileSync(join(import.meta.dir, "install.ps1"), join(shared, "install.ps1"));
    const { code, out } = await as(
      OWNER,
      `& '${shared}\\install.ps1' '${shared}\\${version}' -Programs '${shared}'`,
    );
    console.log(out);
    expect(code).toBe(0);
    fs.mkdirSync(data, { recursive: true });
    fs.writeFileSync(join(data, "model-routing.json"), JSON.stringify(localRouting()));
    await admin(`icacls '${data}' /setowner ${OWNER} /t /q | Out-Null`);
  }, 300_000);

  afterEach(async () => {
    await admin(`Stop-ScheduledTask '${TASK}'`, true);
    await allGone();
    await llm?.stop();
    llm = undefined;
  }, 120_000);

  afterAll(async () => {
    await users.remove();
  }, 120_000);

  it("the user who installed it is no administrator, and the task keeps no password", async () => {
    const groups = await as(OWNER, "whoami /groups");
    expect(groups.out).toContain("S-1-5-32-545");
    expect(groups.out).not.toContain("S-1-5-32-544");
    const xml = await admin(`Export-ScheduledTask '${TASK}'`);
    expect(xml).toContain("<LogonType>InteractiveToken</LogonType>");
    expect(xml).not.toContain("HighestAvailable");
  });

  it("starts at the logon without a window, and an agent answers from the jail", async () => {
    const scripted = await model({ answer: "The gym is at 15:30." });
    await logIn();
    await agentsCanStart();
    const question = "When is the gym&pool open, 50%TEMP%?";
    const { code, out } = await hn("ask", `'${question}'`);
    expect(code).toBe(0);
    expect(out).toContain("The gym is at 15:30.");
    // As it was typed: no shell has read it on the way.
    expect(JSON.stringify(scripted.requests)).toContain(question);
    expect(fs.existsSync(mark)).toBe(false);
    const [starter] = await named("starter.exe");
    const [hostd] = await named("hostd.exe");
    expect(hostd?.parent).toBe(starter?.id as number);
    expect(String(hostd?.session)).toBe((await session()) as string);
    // Only a program in the same session sees its windows.
    const seen = join(shared, "windows.txt");
    const look = join(shared, "look.ps1");
    fs.writeFileSync(
      look,
      // The last line shows that the session, and so the task, has the variable.
      `& { Get-Process hostd, starter | ForEach-Object { "[$($_.Name)$($_.MainWindowHandle)]" }; "[BUN_BE_BUN=$env:BUN_BE_BUN]" } | Out-File '${seen}' -Encoding Ascii`,
    );
    await as(
      OWNER,
      `$ErrorActionPreference = 'Stop'
       $action = New-ScheduledTaskAction -Execute powershell.exe -Argument '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File ${look}'
       $me = [Security.Principal.WindowsIdentity]::GetCurrent().Name
       Register-ScheduledTask hn-look -Action $action -Principal (New-ScheduledTaskPrincipal -UserId $me -LogonType Interactive) -Force | Out-Null
       Start-ScheduledTask hn-look`,
    );
    const windows = await until(
      "the windows are listed",
      async () =>
        fs.existsSync(seen) &&
        fs.readFileSync(seen, "utf8").includes("BUN_BE_BUN") &&
        fs.readFileSync(seen, "utf8"),
    );
    expect(windows.trim().split(/\s+/)).toEqual(["[hostd0]", "[starter0]", "[BUN_BE_BUN=1]"]);
  });

  it("C-21 the node key is in the credential store and is still there after a new logon", async () => {
    const kept = fs.readFileSync(join(data, "node.db.key"), "utf8");
    expect(kept).toStartWith("keychain:");
    // What stays when the machine is restarted. A credential of the session would not.
    const stored = await as(OWNER, "cmdkey /list");
    expect(stored.out).toMatch(/Home Node[\s\S]*?Local machine persistence/);
    await model({ answer: "Still at 15:30." });
    await logOut();
    await allGone();
    await logIn();
    await agentsCanStart();
    expect((await hn("ask", "'When is the gym?'")).out).toContain("Still at 15:30.");
    expect(fs.readFileSync(join(data, "node.db.key"), "utf8")).toBe(kept);
  });

  it("the user's programs can open the pipe, and another account cannot write to it", async () => {
    await start();
    await agentsCanStart();
    const pipe = fs
      .readFileSync(join(data, "local", "pipe"), "utf8")
      .trim()
      .split("\\")
      .at(-1);
    const open = (rights: string) => `
      try {
        $pipe = [IO.Pipes.NamedPipeClientStream]::new('.', '${pipe}', [IO.Pipes.PipeDirection]::${rights})
        $pipe.Connect(5000)
        Write-Output 'opened'
      } catch { Write-Output $_.Exception.GetBaseException().GetType().Name }`;
    expect((await as(OWNER, open("InOut"))).out.trim()).toBe("opened");
    for (const rights of ["InOut", "Out"]) {
      expect((await as(OTHER, open(rights))).out.trim()).toBe("UnauthorizedAccessException");
    }
    // Nor the files that name the pipe and prove who hostd is.
    const key = join(data, "local", "key");
    const read = `
      try { [IO.File]::ReadAllText('${key}').Trim() }
      catch { Write-Output $_.Exception.GetBaseException().GetType().Name }`;
    expect((await as(OWNER, read)).out.trim()).toBe(fs.readFileSync(key, "utf8").trim());
    expect((await as(OTHER, read)).out.trim()).toBe("UnauthorizedAccessException");
  });

  it("after a crash hostd is started again, and the old children are gone", async () => {
    const { asking } = await waitingAgent();
    const old = await processes();
    const starter = old.find(({ name }) => name === "starter.exe");
    const served = old.find(({ parent }) => parent === starter?.id);
    expect(served?.name).toBe("hostd.exe");
    await admin(`Stop-Process -Id ${served?.id} -Force`);
    await asking;
    await agentsCanStart();
    const now = (await processes()).map(({ id }) => id);
    const left = old.filter(({ name, id }) => name !== "starter.exe" && now.includes(id));
    expect(left).toEqual([]);
    expect(logged()).toContain("is started again");
  });

  it("hn stop ends it in order, and it stays stopped", async () => {
    const { asking } = await waitingAgent();
    const { code, out } = await hn("stop");
    expect([code, out.trim()]).toEqual([0, "hostd has stopped."]);
    await asking;
    await allGone();
    await until("the task is over", async () => (await task()) === "Ready 0");
    expect(logged().trim().split("\n").at(-1)).toContain("ended with code 0 and stays stopped");
  });

  it("C-06 ending the task leaves nothing behind", async () => {
    const { asking } = await waitingAgent();
    await as(OWNER, `Stop-ScheduledTask '${TASK}'`);
    await allGone();
    await asking;
  });

  it("a hostd that crashes each time is restarted only a few times", async () => {
    const [database, aside] = [join(data, "node.db"), join(data, "node.db.aside")];
    fs.renameSync(database, aside);
    fs.mkdirSync(database);
    try {
      const before = countOf(logged(), "starter: starts ");
      await start();
      await until("the starter gave up", async () => (await task()) === "Ready 1", 90_000);
      expect(countOf(logged(), "starter: starts ") - before).toBe(5);
    } finally {
      fs.rmSync(database, { recursive: true, force: true });
      fs.renameSync(aside, database);
    }
  });

  it("C-25 a damaged bundle is refused, and the installed version stays", async () => {
    const [version = ""] = fs.readdirSync(join(root, "versions"));
    fs.appendFileSync(join(shared, version, "agentd.exe"), "x");
    const { code, out } = await as(
      OWNER,
      `try { & '${shared}\\install.ps1' '${shared}\\${version}' -Programs '${shared}' }
       catch { Write-Output "$_"; $global:LASTEXITCODE = 1 }`,
    );
    expect(code).not.toBe(0);
    expect(out.replaceAll(/\s+/g, " ")).toContain("the bundle is damaged: agentd.exe");
    expect(fs.existsSync(join(root, "versions", version, "hostd.exe"))).toBe(true);
  });

  it("a wrong setting does not restart it", async () => {
    fs.writeFileSync(join(data, "settings.json"), JSON.stringify({ colour: 1 }));
    const before = countOf(logged(), "starter: starts ");
    await start();
    await until("the task is over", async () => (await task()) === "Ready 78");
    expect(countOf(logged(), "starter: starts ") - before).toBe(1);
  });

  const failing = process.env.HN_FAILING_BUNDLE;
  it(
    "an update that fails goes back by itself, with the database from before it",
    async () => {
      const next = basename(failing ?? "");
      fs.cpSync(failing ?? "", join(shared, next), { recursive: true });
      await model({ answer: "The gym is at 15:30." });
      // The task runs only for a user who is logged in. Alone, this test is the first to do that.
      if (!(await session())) await logIn();
      await start();
      await agentsCanStart();
      const program = async () => (await named("hostd.exe")).map(({ path }) => path);
      const before = await program();
      expect((await hn("rules", "add", "mine", "deny", "memory")).code).toBe(0);
      const rules = (await hn("rules")).out;
      expect(rules).toContain("mine");

      const installed = await as(
        OWNER,
        `& '${shared}\\install.ps1' '${shared}\\${next}' -Programs '${shared}'`,
      );
      expect([installed.code, await program()]).toEqual([0, before]);
      expect((await hn("stop")).code).toBe(0);
      await allGone();
      await until("the task is over", async () => (await task()) === "Ready 0");
      await start();
      // From here on nobody does anything.
      const failed = `update: version ${next} failed (store.rolled_back)`;
      await until(
        "hostd says what failed",
        async () => {
          const { out } = await hn("status");
          return out.includes("hostd: running") && out.includes(failed);
        },
        90_000,
      );
      await agentsCanStart();
      expect(await program()).toEqual(before);
      expect((await hn("rules")).out).toBe(rules);
      expect((await hn("ask", "'When is the gym?'")).out).toContain("The gym is at 15:30.");

      expect((await hn("stop")).code).toBe(0);
      await allGone();
      await until("the task is over", async () => (await task()) === "Ready 0");
      await start();
      await agentsCanStart();
      expect(await program()).toEqual(before);
      expect(countOf(logged(), `starter: starts ${next}`)).toBe(1);
    },
    !failing,
  );
});
