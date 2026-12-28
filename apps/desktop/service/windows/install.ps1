# Installs a test build of the node bundle for the current user, as the installer will do later (WS10-P2-08):
#   powershell -ExecutionPolicy Bypass -File apps\desktop\service\windows\install.ps1 apps\desktop\dist\<version>
# It needs no administrator, starts nothing, and changes no setting of the node. The starter comes from
# `cargo build --release --locked -p hn-starter`. -Remove takes everything away again, but no data directory.
param([string]$Bundle, [string]$Starter = "$PSScriptRoot\..\..\..\..\target\release\hn-starter.exe", [switch]$Remove)
$ErrorActionPreference = 'Stop'
$root = Join-Path $env:LOCALAPPDATA 'Programs\Home Node'
# All users of a machine share the names of tasks.
$task = "Home Node $env:USERNAME"

$old = Get-ScheduledTask -TaskPath '\' -TaskName $task -ErrorAction SilentlyContinue
# Windows does not let go of the files of a program that runs.
if ($old -and $old.State -eq 'Running') { throw 'hostd is running: stop it with `hn stop` first' }

if ($Remove) {
  if ($old) { $old | Unregister-ScheduledTask -Confirm:$false }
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
Copy-Item $Starter (Join-Path $root 'starter.exe') -Force
# Only a renamed folder is complete.
Rename-Item "$folder.tmp" $version
# The starter has no console, so a script runs hostd of the same version for the user.
Set-Content (Join-Path $root 'hn.cmd') -Encoding Ascii -Value @(
  '@echo off'
  'setlocal'
  'set "version="'
  'for /f "delims=" %%v in (''""%~dp0starter.exe" version"'') do set "version=%%v"'
  'if not defined version exit /b 78'
  '"%~dp0versions\%version%\hostd.exe" %*'
)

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
