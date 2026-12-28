//! What the menu asks of the task scheduler of Windows. It makes a user and tasks with the name of the real one, so it
//! runs only when asked, as an administrator, on a machine that is thrown away. The tasks run no hostd: that one is
//! tested with the installed task, in service/windows.
#![cfg(windows)]
use std::process::Command;
use std::time::{Duration, Instant};

use hn_desktop::service::{Service, Unit, look, set_at_login, start, stop};

const USER: &str = "hntray";

fn powershell(script: &str) -> String {
    let script = format!("$ErrorActionPreference = 'Stop'; {script}");
    let output = Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command", &script])
        .output()
        .unwrap();
    let text = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    let error = String::from_utf8_lossy(&output.stderr);
    assert!(output.status.success(), "{script}: {text} {error}");
    text
}

/// Makes the task as install.ps1 does, with another program. Nobody may be logged in on the machine of a test, and then
/// only a task of the kind S4U starts.
fn install(what: &str, logon: &str) {
    powershell(&format!(
        "$me = [Security.Principal.WindowsIdentity]::GetCurrent().Name
         $parts = @{{
           Action = New-ScheduledTaskAction -Execute cmd.exe -Argument '/c {what}'
           Trigger = New-ScheduledTaskTrigger -AtLogOn -User $me
           Principal = New-ScheduledTaskPrincipal -UserId $me -LogonType {logon} -RunLevel Limited
         }}
         Register-ScheduledTask -TaskName ('Home Node ' + $env:USERNAME) @parts -Force | Out-Null"
    ));
}

/// Leaves no task behind when a test fails.
struct Installed;
impl Drop for Installed {
    fn drop(&mut self) {
        stop();
        powershell(
            "Unregister-ScheduledTask ('Home Node ' + $env:USERNAME) -Confirm:$false -ErrorAction SilentlyContinue",
        );
    }
}

fn unit(is_active: bool, failed_with: Option<i32>, at_login: Option<bool>) -> Service {
    Service::Installed(Unit {
        is_active,
        failed_with,
        at_login,
    })
}

fn expect(what: &Service) {
    let end = Instant::now() + Duration::from_secs(60);
    loop {
        let now = look();
        if now == *what {
            return;
        }
        assert!(Instant::now() < end, "{now:?} and not {what:?}");
        std::thread::sleep(Duration::from_millis(500));
    }
}

const FOR_A_WHILE: &str = "ping -n 300 127.0.0.1 >nul";

#[test]
#[ignore = "makes tasks on this machine"]
fn the_menu_starts_stops_and_switches_the_task() {
    assert_eq!(look(), Service::NotInstalled);
    assert!(!start() && !stop() && !set_at_login(true));

    let _installed = Installed;
    install(FOR_A_WHILE, "S4U");
    expect(&unit(false, None, Some(true)));
    assert!(start());
    expect(&unit(true, None, Some(true)));
    // The switch leaves what runs alone.
    assert!(set_at_login(false));
    expect(&unit(true, None, Some(false)));
    assert!(stop());
    // What Windows ended has not failed.
    expect(&unit(false, None, Some(false)));

    // The docs tell people to disable the task. A click still starts it, and it stays off at the logon.
    assert!(set_at_login(true));
    powershell("Disable-ScheduledTask ('Home Node ' + $env:USERNAME) | Out-Null");
    expect(&unit(false, None, Some(false)));
    assert!(start());
    expect(&unit(true, None, Some(false)));
    assert!(stop());
    powershell("Disable-ScheduledTask ('Home Node ' + $env:USERNAME) | Out-Null");
    assert!(set_at_login(true));
    expect(&unit(false, None, Some(true)));

    // The codes with which the starter gives up.
    for code in [78, 1] {
        install(&format!("exit {code}"), "S4U");
        assert!(start());
        expect(&unit(false, Some(code), Some(true)));
    }
    install("exit 0", "S4U");
    assert!(start());
    expect(&unit(false, None, Some(true)));
}

/// Runs `as_the_user` as a user who is no administrator.
#[test]
#[ignore = "makes a user on this machine"]
fn a_user_without_rights_can_switch_their_own_task() {
    let program = std::env::current_exe().unwrap();
    let program = program.display();
    let code = powershell(&format!(
        "$folder = 'C:\\hn-tray'
         New-Item -ItemType Directory $folder -Force | Out-Null
         icacls $folder /grant 'Users:(OI)(CI)M' /q | Out-Null
         Copy-Item '{program}' \"$folder\\task.exe\"
         $secret = ConvertTo-SecureString ('Aa1!' + [guid]::NewGuid()) -AsPlainText -Force
         New-LocalUser {USER} -Password $secret | Out-Null
         try {{
           Add-LocalGroupMember Users {USER} -ErrorAction SilentlyContinue
           $who = [pscredential]::new(\"$env:COMPUTERNAME\\{USER}\", $secret)
           # The new process inherits the variables of this one.
           $env:USERNAME = '{USER}'
           $said = @{{ RedirectStandardOutput = \"$folder\\out.txt\"; RedirectStandardError = \"$folder\\err.txt\" }}
           $run = Start-Process \"$folder\\task.exe\" '--ignored --exact as_the_user' -Credential $who -LoadUserProfile -WorkingDirectory $folder -PassThru @said
           $null = $run.Handle
           $run.WaitForExit()
           Get-Content \"$folder\\out.txt\", \"$folder\\err.txt\"
           'code ' + $run.ExitCode
         }} finally {{
           Remove-LocalUser {USER}
         }}"
    ));
    assert!(
        code.contains("1 passed") && code.ends_with("code 0"),
        "{code}"
    );
}

#[test]
#[ignore = "a part of a_user_without_rights_can_switch_their_own_task"]
fn as_the_user() {
    let groups = powershell("whoami /groups");
    assert!(groups.contains("S-1-5-32-545") && !groups.contains("S-1-5-32-544"));
    let _installed = Installed;
    install(FOR_A_WHILE, "Interactive");
    expect(&unit(false, None, Some(true)));
    assert!(set_at_login(false));
    expect(&unit(false, None, Some(false)));
    assert!(set_at_login(true));
    expect(&unit(false, None, Some(true)));
}
