# Installs a test build of the node bundle for the current user, as the installer will do later (WS10-P2-08):
#   powershell -ExecutionPolicy Bypass -File apps\desktop\service\windows\install.ps1 apps\desktop\dist\<version>
# It needs no administrator, starts nothing, and changes no setting of the node. The starter and `hn`
# come from `cargo build --release --locked -p hn-starter`. -Remove takes everything away again, but no data directory.
param([string]$Bundle, [string]$Programs = "$PSScriptRoot\..\..\..\..\target\release", [switch]$Remove)
$ErrorActionPreference = 'Stop'
$root = Join-Path $env:LOCALAPPDATA 'Programs\Home Node'
# All users of a machine share the names of tasks.
$task = "Home Node $env:USERNAME"

function Find-Task { Get-ScheduledTask -TaskPath '\' -TaskName $task -ErrorAction SilentlyContinue }
# Windows does not let go of the files of a program that runs. After `hn stop` the task needs a moment to end.
for ($i = 0; $i -lt 20 -and (Find-Task).State -eq 'Running'; $i++) {
  Start-Sleep -Milliseconds 250
}
if ((Find-Task).State -eq 'Running') { throw 'hostd is running: stop it with `hn stop` first' }

if ($Remove) {
  if (Find-Task) { Find-Task | Unregister-ScheduledTask -Confirm:$false }
  if (Test-Path $root) { Remove-Item $root -Recurse -Force }
  return
}

if (-not $Bundle -or -not (Test-Path (Join-Path $Bundle 'manifest.json'))) { throw 'name the folder of a complete bundle' }
$Bundle = (Resolve-Path $Bundle).Path
$version = Split-Path $Bundle -Leaf
$folder = Join-Path $root "versions\$version"
New-Item -ItemType Directory (Join-Path $root 'versions') -Force | Out-Null
# What an interrupted run has left. A test build has the same version each time.
foreach ($path in "$folder.tmp", $folder) { if (Test-Path $path) { Remove-Item $path -Recurse -Force } }
Copy-Item $Bundle "$folder.tmp" -Recurse
Copy-Item (Join-Path $Programs 'hn-starter.exe') (Join-Path $root 'starter.exe') -Force
Copy-Item (Join-Path $Programs 'hn.exe') $root -Force
# Only a renamed folder is complete.
Rename-Item "$folder.tmp" $version
$me = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$settings = @{
  # A laptop on its battery runs it too, and for as long as the user is logged in.
  AllowStartIfOnBatteries = $true; DontStopIfGoingOnBatteries = $true; ExecutionTimeLimit = [TimeSpan]::Zero
  MultipleInstances = 'IgnoreNew'
  # Of a normal program. That of a task is lower.
  Priority = 5
}
$parts = @{
  Action = New-ScheduledTaskAction -Execute (Join-Path $root 'starter.exe')
  Trigger = New-ScheduledTaskTrigger -AtLogOn -User $me
  # As the user who is logged in, with no password kept and no rights of an administrator.
  Principal = New-ScheduledTaskPrincipal -UserId $me -LogonType Interactive -RunLevel Limited
  Settings = New-ScheduledTaskSettingsSet @settings
}
Register-ScheduledTask -TaskName $task @parts -Force | Out-Null
Write-Output "Installed version $version. It starts at your next logon, or now: Start-ScheduledTask '$task'"
