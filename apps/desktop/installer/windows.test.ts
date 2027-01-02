// The setup.exe on a clean machine (ADR-0054), for a standard user who is logged in. HN_INSTALLERS is a folder with the
// installer of a version and the one of the next. It makes users, so it runs only as an administrator on a machine
// that is thrown away.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import { join } from "node:path";
import { localRouting, serveModel } from "@hn/testkit";
import { installersIn } from "../test/installers";
import { testUsers } from "../test/windows";
import { FIRST_SCREEN } from "./first-screen";

const folder = process.env.HN_INSTALLERS;

/** What to do every second until the program `$run` ends. */
const untilItEnds = (action: string) => `
  Add-Type -Namespace Win -Name Api -MemberDefinition @'
    [DllImport("user32.dll")] public static extern IntPtr GetDlgItem(IntPtr window, int id);
    [DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr window);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string kind, IntPtr title);
    [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr window, uint message, IntPtr w, IntPtr l);
'@
  $end = (Get-Date).AddMinutes(2)
  while (-not $run.WaitForExit(1000)) {
    if ((Get-Date) -gt $end) { $run.Kill(); throw 'the installer does not end' }
    ${action}
  }`;

/** 1 is the button Next, Install or Finish of a page. */
const clickNext = untilItEnds(`
    $run.Refresh()
    $button = [Win.Api]::GetDlgItem($run.MainWindowHandle, 1)
    if ($button -ne 0 -and [Win.Api]::IsWindowEnabled($button)) {
      $null = [Win.Api]::PostMessage($run.MainWindowHandle, 0x111, 1, 0)
    }`);

/** Closes each dialog that can be seen. A message belongs to the hidden window of the installer, so it is no main window. */
const closeDialogs = untilItEnds(`
    $window = [IntPtr]::Zero
    while (($window = [Win.Api]::FindWindowEx(0, $window, '#32770', 0)) -ne 0) {
      $owner = [uint32]0
      $null = [Win.Api]::GetWindowThreadProcessId($window, [ref]$owner)
      if ($owner -eq $run.Id -and [Win.Api]::IsWindowVisible($window)) {
        $null = [Win.Api]::PostMessage($window, 0x10, 0, 0)
      }
    }`);

describe.skipIf(process.platform !== "win32" || !folder)("the setup.exe", () => {
  const shared = "C:\\hn-installer";
  const users = testUsers(shared);
  const { OWNER, TASK, data, root, admin, as, until, processes, named, allGone, task } = users;
  const app = `C:\\Users\\${OWNER}\\AppData\\Local\\Home Node`;
  let older = "";
  let newer = "";
  let llm: Awaited<ReturnType<typeof serveModel>>;

  /** Runs a program as the user, with these arguments as they are, and gives its exit code. */
  async function run(file: string, args: string, meanwhile = "$run.WaitForExit()") {
    const { code, out } = await as(
      OWNER,
      `$run = Start-Process '${file}' ${args && `'${args}'`} -PassThru; $null = $run.Handle
       ${meanwhile}
       exit $run.ExitCode`,
    );
    if (out.trim()) console.log(out);
    return code;
  }
  const install = (version: string) => run(join(shared, `${version}.exe`), "/S");
  /** Clicks the first button of each page until the installer ends, as soon as it can be clicked. */
  const clickThrough = (version: string) => run(join(shared, `${version}.exe`), "", clickNext);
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

  it("the app opens and shows its first screen, with what the node says", async () => {
    const [look, seen] = [join(shared, "window.ps1"), join(shared, "window.txt")];
    fs.copyFileSync(join(import.meta.dir, "window.ps1"), look);
    // Only a program in the same session sees its windows.
    const started = await as(
      OWNER,
      `$ErrorActionPreference = 'Stop'
       $look = '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File ${look} -App "${join(app, "hn-desktop.exe")}" -Text "${FIRST_SCREEN}" -Out ${seen}'
       $action = New-ScheduledTaskAction -Execute powershell.exe -Argument $look
       $me = [Security.Principal.WindowsIdentity]::GetCurrent().Name
       Register-ScheduledTask hn-look -Action $action -Principal (New-ScheduledTaskPrincipal -UserId $me -LogonType Interactive) -Force | Out-Null
       Start-ScheduledTask hn-look`,
    );
    expect(started).toEqual({ code: 0, out: "" });
    await until("the window was read", async () => fs.existsSync(seen), 180_000);
    // Only an answer of hostd brings it.
    expect(fs.readFileSync(seen, "utf8").split(/\r?\n/)).toContain(FIRST_SCREEN);
  });

  it("a newer version goes beside the old one, and hostd goes on until its next start", async () => {
    const [old, before] = [await hostd(), key()];
    // Switched off, as the tray does it.
    await as(
      OWNER,
      `$task = Get-ScheduledTask '${TASK}'; $task.Triggers[0].Enabled = $false; $task | Set-ScheduledTask | Out-Null`,
    );
    // In its window, always with the choice that is already there.
    expect(await clickThrough(newer)).toBe(0);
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
    // Its window says so before the first page, where it could still remove the app.
    // Closing the first page would end with 1.
    expect(await run(join(shared, `${older}.exe`), "", closeDialogs)).toBe(2);
    expect(fs.existsSync(join(app, "uninstall.exe"))).toBe(true);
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
