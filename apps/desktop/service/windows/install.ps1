# Puts a node bundle in place for the current user (ADR-0054). The installer runs it (installer/windows), and for work
# on the node you can run it yourself:
#   powershell -ExecutionPolicy Bypass -File apps\desktop\service\windows\install.ps1 apps\desktop\dist\<version>
# It needs no administrator and changes no setting of the node. The starter and `hn` come from
# `cargo build --release --locked -p hn-starter`. A hostd that runs goes on, and the new version runs from its next
# start on. -Start starts hostd when it was not installed before. -Move takes the bundle away from where it was.
# -Remove stops hostd and takes everything away again, but no data directory.
param(
  [string]$Bundle, [string]$Programs = "$PSScriptRoot\..\..\..\..\target\release",
  [switch]$Move, [switch]$Start, [switch]$Remove
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$root = Join-Path $env:LOCALAPPDATA 'Programs\Home Node'
# All users of a machine share the names of tasks.
$task = "Home Node $env:USERNAME"

function Find-Task { Get-ScheduledTask -TaskPath '\' -TaskName $task -ErrorAction SilentlyContinue }
# Windows does not let go of the files of a program that runs. After `hn stop` the task needs a moment to end.
function Test-Running([int]$Seconds) {
  for ($i = 0; $i -lt 4 * $Seconds -and (Find-Task).State -eq 'Running'; $i++) { Start-Sleep -Milliseconds 250 }
  (Find-Task).State -eq 'Running'
}

if ($Remove) {
  if (Find-Task) {
    # In order first. A hostd that hangs, or has another data directory than this shell, ends with its task.
    if (Test-Running 0) {
      $hn = Join-Path $root 'hn.exe'
      if (Test-Path $hn) {
        try {
          $stop = Start-Process $hn stop -WindowStyle Hidden -PassThru
          if (-not $stop.WaitForExit(30000)) { $stop.Kill() }
        } catch { Write-Output "hn stop does not work: $_" }
      }
      if (Test-Running 5) { Stop-ScheduledTask $task }
      if (Test-Running 20) { throw 'hostd does not stop' }
    }
    Unregister-ScheduledTask $task -Confirm:$false
  }
  # The job object ends the last processes a moment after the task.
  for ($i = 0; Test-Path $root; $i++) {
    try { Remove-Item $root -Recurse -Force } catch { if ($i -ge 20) { throw }; Start-Sleep -Milliseconds 500 }
  }
  return
}

if (-not $Bundle -or -not (Test-Path (Join-Path $Bundle 'manifest.json'))) { throw 'name the folder of a complete bundle' }
$Bundle = (Resolve-Path $Bundle).Path
$version = Split-Path $Bundle -Leaf
$folder = Join-Path $root "versions\$version"
$new = "$folder.tmp"
New-Item -ItemType Directory (Join-Path $root 'versions') -Force | Out-Null

# What an interrupted run has left.
if (Test-Path $new) { Remove-Item $new -Recurse -Force }
if ($Move) { Move-Item $Bundle $new } else { Copy-Item $Bundle $new -Recurse }
foreach ($file in (Get-Content (Join-Path $new 'manifest.json') -Raw | ConvertFrom-Json).files) {
  $path = Join-Path $new $file.path
  if (-not (Test-Path $path) -or (Get-FileHash $path -Algorithm SHA256).Hash -ne $file.sha256) {
    throw "the bundle is damaged: $($file.path)"
  }
}
if (Test-Path $folder) {
  $same = (Get-FileHash "$folder\manifest.json").Hash -eq (Get-FileHash "$new\manifest.json").Hash
  if ($same) {
    Remove-Item $new -Recurse -Force
  } else {
    # Only test builds have the same version and other files.
    if (Test-Running 5) { throw 'this version of hostd is running: stop it with `hn stop` first' }
    Remove-Item $folder -Recurse -Force
  }
}
# Only a renamed folder is complete.
if (Test-Path $new) { Rename-Item $new $version }

# A program that runs cannot be overwritten, but it can get another name.
foreach ($pair in @('hn-starter.exe', 'starter.exe'), @('hn.exe', 'hn.exe')) {
  $from = Join-Path $Programs $pair[0]
  $to = Join-Path $root $pair[1]
  Get-ChildItem $root -Filter "$($pair[1]).*.old" | Remove-Item -Force -ErrorAction SilentlyContinue
  Copy-Item $from "$to.new" -Force
  if (Test-Path $to) { Rename-Item $to "$($pair[1]).$([guid]::NewGuid()).old" }
  Rename-Item "$to.new" $pair[1]
  Get-ChildItem $root -Filter "$($pair[1]).*.old" | Remove-Item -Force -ErrorAction SilentlyContinue
}

$old = Find-Task
$me = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$settings = @{
  # A laptop on its battery runs it too, and for as long as the user is logged in.
  AllowStartIfOnBatteries = $true; DontStopIfGoingOnBatteries = $true; ExecutionTimeLimit = [TimeSpan]::Zero
  MultipleInstances = 'IgnoreNew'
  # Of a normal program. That of a task is lower.
  Priority = 5
}
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $me
# The user may have switched it off: in the tray the trigger, by hand the whole task.
if ($old) { $trigger.Enabled = $old.Settings.Enabled -and [bool]@($old.Triggers | Where-Object { $_.Enabled }) }
$parts = @{
  Action = New-ScheduledTaskAction -Execute (Join-Path $root 'starter.exe')
  Trigger = $trigger
  # As the user who is logged in, with no password kept and no rights of an administrator.
  Principal = New-ScheduledTaskPrincipal -UserId $me -LogonType Interactive -RunLevel Limited
  Settings = New-ScheduledTaskSettingsSet @settings
}
Register-ScheduledTask -TaskName $task @parts -Force | Out-Null
if ($Start -and -not $old) {
  Start-ScheduledTask $task
  Write-Output "Installed version $version. hostd runs now, and from each logon on."
} else {
  Write-Output "Installed version $version. It runs from the next start of hostd on: Start-ScheduledTask '$task'"
}
