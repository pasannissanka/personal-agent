// Users of a Windows machine that is thrown away, for the tests of the task and of the installer. One logs in over RDP
// to this machine. It needs an administrator.
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import { join } from "node:path";
import { runProgram } from "@hn/testkit";

export interface Process {
  id: number;
  parent: number;
  name: string;
  path: string | null;
  session: number;
}

/** `shared` is a new folder that both users can write to. */
export function testUsers(shared: string) {
  const OWNER = "hnowner";
  const OTHER = "hnother";
  const TASK = `Home Node ${OWNER}`;
  const data = `C:\\Users\\${OWNER}\\.homenode`;
  const root = `C:\\Users\\${OWNER}\\AppData\\Local\\Programs\\Home Node`;
  // Of users that exist only while this runs.
  const password = `Aa1!${randomBytes(16).toString("hex")}`;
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

  const task = async () => {
    const said = await admin(`
      $task = Get-ScheduledTask -TaskName '${TASK}'
      "$($task.State) $(($task | Get-ScheduledTaskInfo).LastTaskResult)"`);
    return said;
  };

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

  async function create() {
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
  }
  async function remove() {
    await logOut();
    await admin(`
      Unregister-ScheduledTask '${TASK}', hn-look -Confirm:$false -ErrorAction SilentlyContinue
      cmdkey /delete:TERMSRV/127.0.0.2 | Out-Null
      foreach ($name in '${OWNER}', '${OTHER}') { Remove-LocalUser $name }`);
  }

  const who = { OWNER, OTHER, TASK, data, root };
  const look = { until, processes, named, allGone, task, session };
  return { ...who, ...look, admin, as, logIn, logOut, create, remove };
}
