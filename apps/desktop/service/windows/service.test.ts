// The task as install.ps1 leaves it, for a standard user who logs in (ADR-0054). It makes two users and logs one in over
// RDP to this machine, so it runs only with HN_SERVICE_TEST=1, as an administrator, on a machine that is thrown away.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import { join } from "node:path";
import { localRouting, runProgram, serveModel } from "@hn/testkit";

const OWNER = "hnowner";
const OTHER = "hnother";
const TASK = `Home Node ${OWNER}`;
const isOn = process.platform === "win32" && process.env.HN_SERVICE_TEST === "1";

interface Process {
  id: number;
  parent: number;
  name: string;
  path: string | null;
  session: number;
}

describe.skipIf(!isOn)("the installed task", () => {
  const shared = "C:\\hn-service";
  const data = `C:\\Users\\${OWNER}\\.homenode`;
  const root = `C:\\Users\\${OWNER}\\AppData\\Local\\Programs\\Home Node`;
  const log = join(root, "hostd.log");
  // Of users that exist only while this runs.
  const password = `Aa1!${randomBytes(16).toString("hex")}`;
  let llm: Awaited<ReturnType<typeof serveModel>> | undefined;
  let calls = 0;

  /** Runs a script as the administrator that runs this test. */
  async function admin(script: string, isAllowedToFail = false) {
    const text = `$ErrorActionPreference = 'Stop'\n$ProgressPreference = 'SilentlyContinue'\n${script}`;
    const encoded = Buffer.from(text, "utf16le").toString("base64");
    const env = { ...(process.env as Record<string, string>), HN_TEST_PASSWORD: password };
    const args = ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded];
    const { code, out, err } = await runProgram("powershell.exe", args, { env });
    if (code !== 0 && !isAllowedToFail) throw new Error(`${script}: ${code} ${out} ${err}`);
    return out.trim();
  }

  /** Runs a script as one of the two users, in a logon of its own beside the one on the screen. */
  async function as(user: string, script: string) {
    const file = join(shared, `call${++calls}`);
    const lines = [
      "$ProgressPreference = 'SilentlyContinue'",
      // The variables come from the administrator. These say who it is.
      `$env:USERNAME = '${user}'; $env:USERPROFILE = 'C:\\Users\\${user}'`,
      '$env:LOCALAPPDATA = "$env:USERPROFILE\\AppData\\Local"; $env:APPDATA = "$env:USERPROFILE\\AppData\\Roaming"',
      '$env:TEMP = "$env:LOCALAPPDATA\\Temp"; $env:TMP = $env:TEMP',
      "$global:LASTEXITCODE = 0",
      `& { ${script} } *> '${file}.txt'`,
      "if (-not $? -and $LASTEXITCODE -eq 0) { exit 1 }",
      "exit $LASTEXITCODE",
    ];
    fs.writeFileSync(`${file}.ps1`, lines.join("\r\n"));
    const code = await admin(`
      $secret = ConvertTo-SecureString $env:HN_TEST_PASSWORD -AsPlainText -Force
      $who = [pscredential]::new("$env:COMPUTERNAME\\${user}", $secret)
      $run = Start-Process powershell.exe '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File ${file}.ps1' -Credential $who -LoadUserProfile -WorkingDirectory '${shared}' -WindowStyle Hidden -PassThru
      $null = $run.Handle
      $run.WaitForExit()
      $run.ExitCode`);
    // Windows PowerShell writes UTF-16.
    return {
      code: Number(code),
      out: fs.readFileSync(`${file}.txt`, "utf16le").replace("\ufeff", ""),
    };
  }
  const hn = (...args: string[]) => as(OWNER, `& '${root}\\hn.exe' ${args.join(" ")}`);

  async function until<T>(what: string, check: () => Promise<T | undefined | false>, ms = 60_000) {
    for (const end = Date.now() + ms; ; ) {
      const got = await check();
      if (got) return got;
      if (Date.now() > end) throw new Error(`not in ${ms} ms: ${what}`);
      await Bun.sleep(500);
    }
  }

  /** What runs from the folder of the node. */
  async function processes(): Promise<Process[]> {
    const said = await admin(`
      $all = @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like '${root}\\*' } | ForEach-Object {
        @{ id = $_.ProcessId; parent = $_.ParentProcessId; name = $_.Name; path = $_.ExecutablePath; session = $_.SessionId }
      })
      ConvertTo-Json -Compress -InputObject $all`);
    return JSON.parse(said);
  }
  const named = async (name: string) => (await processes()).filter((one) => one.name === name);
  const allGone = () =>
    until("nothing of the node runs", async () => (await processes()).length === 0);
  const agentsCanStart = () =>
    until(
      "hn status says that agents can start",
      async () => (await hn("status")).out.includes("agents: can start here"),
      90_000,
    );
  const task = async () => {
    const said = await admin(`
      $task = Get-ScheduledTask -TaskName '${TASK}'
      "$($task.State) $(($task | Get-ScheduledTaskInfo).LastTaskResult)"`);
    return said;
  };
  const start = () => as(OWNER, `Start-ScheduledTask '${TASK}'`);
  const logged = () => fs.readFileSync(log, "utf8");
  const countOf = (text: string, word: string) => text.split(word).length - 1;

  /** A model for the next start of hostd, which reads the settings only then. */
  async function model(script: Parameters<typeof serveModel>[0]) {
    llm = await serveModel(script);
    fs.writeFileSync(join(data, "settings.json"), JSON.stringify({ llamaServerPort: llm.port }));
    return llm;
  }

  async function logIn() {
    await admin(`
      $settings = 'HKCU:\\Software\\Microsoft\\Terminal Server Client'
      New-Item $settings -Force | Out-Null
      Set-ItemProperty $settings AuthenticationLevelOverride 0 -Type DWord
      cmdkey /generic:TERMSRV/127.0.0.2 /user:"$env:COMPUTERNAME\\${OWNER}" /pass:$env:HN_TEST_PASSWORD | Out-Null
      Start-Process mstsc '/v:127.0.0.2 /w:1024 /h:768'`);
    await until("the user is logged in", session, 120_000);
  }
  const session = async () =>
    /\s(\d+)\s+Active/.exec(
      await admin(`query session ${OWNER} 2>$null; $global:LASTEXITCODE = 0`, true),
    )?.[1];
  async function logOut() {
    const id = await session();
    if (id) await admin(`logoff ${id}`);
    await until("the user is logged out", async () => !(await session()));
    await admin("Stop-Process -Name mstsc -Force -ErrorAction SilentlyContinue", true);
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
  const it = (name: string, body: () => Promise<void>) =>
    test(name, async () => {
      try {
        await body();
      } catch (error) {
        console.log(fs.existsSync(log) ? logged() : "no log", await task(), await processes());
        throw error;
      }
    }, 150_000);

  beforeAll(async () => {
    await admin(`
      $secret = ConvertTo-SecureString $env:HN_TEST_PASSWORD -AsPlainText -Force
      foreach ($name in '${OWNER}', '${OTHER}') {
        New-LocalUser $name -Password $secret | Out-Null
        Add-LocalGroupMember Users $name -ErrorAction SilentlyContinue
      }
      Add-LocalGroupMember 'Remote Desktop Users' '${OWNER}'
      New-Item -ItemType Directory '${shared}' | Out-Null
      icacls '${shared}' /grant 'Users:(OI)(CI)M' /q | Out-Null
      Set-ItemProperty 'HKLM:\\System\\CurrentControlSet\\Control\\Terminal Server' fDenyTSConnections 0
      Start-Service TermService`);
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
    await logOut();
    await admin(`
      Unregister-ScheduledTask '${TASK}', hn-look -Confirm:$false -ErrorAction SilentlyContinue
      cmdkey /delete:TERMSRV/127.0.0.2 | Out-Null
      foreach ($name in '${OWNER}', '${OTHER}') { Remove-LocalUser $name }`);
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
    const [starter] = await named("starter.exe");
    const [hostd] = await named("hostd.exe");
    expect(hostd?.parent).toBe(starter?.id as number);
    expect(String(hostd?.session)).toBe((await session()) as string);
    // Only a program in the same session sees its windows.
    const seen = join(shared, "windows.txt");
    const look = join(shared, "look.ps1");
    fs.writeFileSync(
      look,
      `Get-Process hostd, starter | ForEach-Object { "[$($_.Name)$($_.MainWindowHandle)]" } | Out-File '${seen}' -Encoding Ascii`,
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
        fs.readFileSync(seen, "utf8").includes("starter") &&
        fs.readFileSync(seen, "utf8"),
    );
    expect(windows.trim().split(/\s+/)).toEqual(["[hostd0]", "[starter0]"]);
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

  it("a wrong setting does not restart it", async () => {
    fs.writeFileSync(join(data, "settings.json"), JSON.stringify({ colour: 1 }));
    const before = countOf(logged(), "starter: starts ");
    await start();
    await until("the task is over", async () => (await task()) === "Ready 78");
    expect(countOf(logged(), "starter: starts ") - before).toBe(1);
  });
});
