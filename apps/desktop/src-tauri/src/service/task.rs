//! The task at the logon on Windows, which `service/windows/install.ps1` makes. PowerShell speaks to the task scheduler:
//! `schtasks` answers in the language of the user.
use std::os::windows::process::CommandExt;
use std::path::Path;
use std::process::Command;
use std::time::Duration;

use super::{Service, output_of, read_unit};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Finds the task. The scripts are fixed texts: nothing from outside becomes a part of them. The module comes from
/// Windows and not from a folder of the user.
const FIND: &str = r#"
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Import-Module "$PSHOME\Modules\ScheduledTasks"
$at = @{ TaskPath = '\'; TaskName = 'Home Node ' + $env:USERNAME }
$task = Get-ScheduledTask @at -ErrorAction SilentlyContinue
"#;

/// Says it as systemd does. The starter ends with a code up to 255 when it does not start hostd again. A larger one
/// comes from Windows, for example after a logout.
const LOOK: &str = r"
if (-not $task) { 'LoadState=not-found'; return }
$code = ($task | Get-ScheduledTaskInfo).LastTaskResult
$state = if ('Running', 'Queued' -contains $task.State) { 'active' } elseif ($code -ge 1 -and $code -le 255) { 'failed' } else { 'inactive' }
$triggers = @($task.Triggers | Where-Object { $_ })
$on = $task.Settings.Enabled -and @($triggers | Where-Object { $_.Enabled })
$file = if (-not $triggers) { 'none' } elseif ($on) { 'enabled' } else { 'disabled' }
'LoadState=loaded', ('ActiveState=' + $state), ('UnitFileState=' + $file), ('ExecMainStatus=' + $code)
";

/// Windows does not start a task that is disabled. Then only its triggers go off, so that it still waits for a click.
const START: &str = r"
if (-not $task.Settings.Enabled) {
  $task.Settings.Enabled = $true
  foreach ($trigger in $task.Triggers) { $trigger.Enabled = $false }
  $task | Set-ScheduledTask | Out-Null
}
Start-ScheduledTask @at
";

const STOP: &str = "Stop-ScheduledTask @at";

const ON: &str = r"
$task.Settings.Enabled = $true
foreach ($trigger in $task.Triggers) { $trigger.Enabled = $true }
$task | Set-ScheduledTask | Out-Null
";

const OFF: &str = r"
foreach ($trigger in $task.Triggers) { $trigger.Enabled = $false }
$task | Set-ScheduledTask | Out-Null
";

/// Runs a script on the task, without a window. None when it fails or takes too long.
fn powershell(script: &str) -> Option<String> {
    let windows = std::env::var_os("SystemRoot")?;
    // By its path: a program of this name in another folder must not run.
    let program = Path::new(&windows).join(r"System32\WindowsPowerShell\v1.0\powershell.exe");
    output_of(
        Command::new(program)
            .args(["-NoLogo", "-NoProfile", "-NonInteractive", "-Command"])
            .arg(format!("{FIND}{script}"))
            .creation_flags(CREATE_NO_WINDOW),
        // The first start after the logon is slow.
        Duration::from_secs(30),
    )
}

pub fn look() -> Service {
    powershell(LOOK).map_or(Service::NoScheduler, |text| read_unit(&text))
}

/// Asks the scheduler to start it, and does not wait until it has. False when it refuses.
pub fn start() -> bool {
    powershell(START).is_some()
}

/// Ends the starter, hostd and its agents at once, as a logout does.
pub fn stop() -> bool {
    powershell(STOP).is_some()
}

/// Whether hostd starts with the user's session. It neither starts nor stops hostd now.
pub fn set_at_login(on: bool) -> bool {
    powershell(if on { ON } else { OFF }).is_some()
}

#[cfg(test)]
mod tests {
    #[test]
    fn it_looks_for_the_task_that_the_installer_makes() {
        let installer = include_str!("../../../service/windows/install.ps1");
        assert!(installer.contains("\n$task = \"Home Node $env:USERNAME\""));
        assert!(super::FIND.contains("TaskName = 'Home Node ' + $env:USERNAME"));
    }
}
