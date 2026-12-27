# Runs as the standard user hnuser.
param([string]$What)
$root = 'C:\hn-trial'; $out = "$root\out\probe.txt"; $me = [Security.Principal.WindowsIdentity]::GetCurrent().Name
function Task($name, $trigger, $logon, $arguments, $exe = 'starter.exe') {
  $xml = @"
<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.4" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <Triggers>$trigger</Triggers>
  <Principals><Principal id="a"><UserId>$me</UserId><LogonType>$logon</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries><StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <RestartOnFailure><Interval>PT1M</Interval><Count>3</Count></RestartOnFailure>
  </Settings>
  <Actions Context="a"><Exec><Command>$root\v1\$exe</Command><Arguments>$arguments</Arguments></Exec></Actions>
</Task>
"@
  $file = "$root\out\$name.xml"; Set-Content $file $xml -Encoding Unicode
  "task ${name}: $(schtasks /create /tn "hn-$name" /xml $file /f 2>&1) [$LASTEXITCODE]"
}
if ($What -eq 'setup') {
  "admin: $(([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole('Administrators'))"
  & "$root\v1\probe.exe" seed $out 0
  $logon = "<LogonTrigger><UserId>$me</UserId></LogonTrigger>"
  Task 'logon' $logon 'InteractiveToken' "run task-at-logon $out stay"
  Task 'console' $logon 'InteractiveToken' "task-without-starter $out stay" 'probe.exe'
  Task 'crash' $logon 'InteractiveToken' "run crash-exit-1 $out 1"
  Task 'any-user' '<LogonTrigger/>' 'InteractiveToken' "run any $out 0"
  Task 'boot' '<BootTrigger/>' 'S4U' "run boot $out 0"
  Task 's4u' '' 'S4U' "run s4u $out stay"
  "run key: $(reg add HKCU\Software\Microsoft\Windows\CurrentVersion\Run /v hn /d "$root\v1\starter.exe run run-key $out stay" /f 2>&1)"
  "per-user service: $(sc.exe create hnuserown type= userown start= auto binPath= "$root\v1\starter.exe service x $out stay" 2>&1)"
  "service: $(sc.exe create hnplain binPath= "$root\v1\starter.exe service x $out stay" 2>&1)"
}
if ($What -eq 's4u') { "s4u: $(schtasks /run /tn hn-s4u 2>&1)"; Start-Sleep 15; schtasks /query /tn hn-s4u /v /fo list | Select-String 'Last Result|Status|Logon Mode' }
if ($What -eq 'files') {
  # A version is in use while these run.
  $d = "$root\out\files"; New-Item -ItemType Directory "$d\2.tmp" -Force | Out-Null
  Copy-Item "$root\v1" "$d\1" -Recurse
  $p = Start-Process "$d\1\probe.exe" "files $out stay" -PassThru -WindowStyle Hidden; Start-Sleep 3
  function Try-It($name, $do) { try { & $do; "${name}: works" } catch { "${name}: $($_.Exception.Message)" } }
  $ErrorActionPreference = 'Stop'
  Try-It 'new version beside a running one' { Rename-Item "$d\2.tmp" '2' }
  Try-It 'overwrite a running program' { Copy-Item "$root\v1\starter.exe" "$d\1\probe.exe" -Force }
  Try-It 'delete a running program' { Remove-Item "$d\1\probe.exe" -Force }
  Try-It 'rename the folder of a running program' { Rename-Item "$d\1" 'old' }
  Try-It 'junction without administrator' { New-Item -ItemType Junction "$d\current" -Target "$d\2" | Out-Null }
  Try-It 'symlink without administrator' { New-Item -ItemType SymbolicLink "$d\link" -Target "$d\2" | Out-Null }
  Set-Content "$d\state" 'old'; Set-Content "$d\state.tmp" 'new'
  Try-It 'replace a small file by rename' { [IO.File]::Replace("$d\state.tmp", "$d\state", [NullString]::Value); if ((Get-Content "$d\state") -ne 'new') { throw 'old' } }
  Stop-Process $p.Id
}
