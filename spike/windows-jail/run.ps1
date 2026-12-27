# Windows jail trial (WS03-P2-02), never merged. For a throwaway machine only: it makes users, a file share and network
# filters. The administrator's part is here; everything that hostd would do runs as a standard user, hn-host-trial.
param([string]$Trial, [string]$Bin, [ValidateSet("table", "rest")][string]$Part)
$ErrorActionPreference = "Stop"
$dir = "C:\hn-trial"
function Native { & $args[0] @($args | Select-Object -Skip 1); if ($LASTEXITCODE -ne 0) { throw "$($args[0]) ended with $LASTEXITCODE" } }
function Section($name) { Write-Host "`n===== $name" }

Section "machine"
Get-ComputerInfo OsName, OsVersion, OsBuildNumber | Format-List | Out-String | Write-Host
Write-Host "administrator session: $((Get-Process -Id $PID).SessionId), processors: $env:NUMBER_OF_PROCESSORS"

Section "setup"
New-Item -ItemType Directory -Force $dir, "$dir\tmp", "$dir\cfg", "$dir\secret", "$dir\user-only", "$dir\share", "C:\hn-open" | Out-Null
Copy-Item $Trial "$dir\trial.exe"
Copy-Item "$Bin\*.exe" $dir
Copy-Item (Get-Command node).Source "$dir\node.exe"
foreach ($user in "hn-host-trial", "hn-jail-trial") {
  $password = "Aa1!" + [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(12))
  New-LocalUser $user -Password (ConvertTo-SecureString $password -AsPlainText -Force) -PasswordNeverExpires | Out-Null
  Add-LocalGroupMember -SID S-1-5-32-545 -Member $user
  $file = if ($user -eq "hn-jail-trial") { "$dir\secret\jail-password" } else { "$dir\secret\host-password" }
  [IO.File]::WriteAllText($file, $password)
  Write-Host "$file $((Get-Item $file).Length)"
}
# Users and AppContainers read the programs. Only the user of hostd writes tmp and cfg and reads the password.
Native icacls $dir /inheritance:r /grant "*S-1-5-32-544:(OI)(CI)F" "*S-1-5-18:(OI)(CI)F" "*S-1-5-32-545:(OI)(CI)RX" "*S-1-15-2-1:(OI)(CI)RX" /q
Native icacls "$dir\tmp" /inheritance:r /grant "*S-1-5-32-544:(OI)(CI)F" "*S-1-5-18:(OI)(CI)F" "hn-host-trial:(OI)(CI)F" "*S-1-5-32-545:RX" /q
Native icacls "$dir\cfg" /grant "hn-host-trial:(OI)(CI)M" /q
Native icacls "$dir\secret" /inheritance:r /grant "*S-1-5-32-544:(OI)(CI)F" "hn-host-trial:(OI)(CI)R" /q
Native icacls "$dir\user-only" /inheritance:r /grant "*S-1-5-32-544:(OI)(CI)F" "hn-jail-trial:(OI)(CI)M" /q
Native icacls "C:\hn-open" /grant "hn-host-trial:(OI)(CI)M" /q
Set-Content "$dir\share\file" "shared"
New-SmbShare -Name hn-trial-share -Path "$dir\share" -ReadAccess (New-Object Security.Principal.SecurityIdentifier "S-1-1-0").Translate([Security.Principal.NTAccount]).Value | Out-Null
$udp = [Net.Sockets.UdpClient]::new("1.1.1.1", 53); $ip = $udp.Client.LocalEndPoint.Address.ToString(); $udp.Close()
Set-Content "$dir\own-ip" $ip
Native "$dir\trial.exe" wfp-add
Get-ChildItem -Recurse $dir | ForEach-Object { "$($_.FullName) $($_.Length)" } | Write-Host

function AsHost($name) {
  Section $name
  $out = "$dir\$name.txt"
  $run = Start-Process -PassThru -NoNewWindow "$dir\trial.exe" (@("as", "hn-host-trial", "$dir\secret\host-password", $out, "$dir\trial.exe") + $args)
  if (-not $run.WaitForExit(420000)) { Write-Host "STUCK after 7 minutes"; Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like "$dir*" } | ForEach-Object CommandLine | Write-Host }
  if (Test-Path $out) { Get-Content $out | Write-Host }
}
if ($Part -eq "rest") {
# "nap-not" is no role of the program: a child that did start would end with 64, a refusal with 70.
Section "a missing primitive refuses the child"
AsHost "refusal-control" refusal
Native "$dir\trial.exe" wfp-remove
AsHost "refusal-no-filters" refusal
Native "$dir\trial.exe" wfp-add
Disable-LocalUser hn-jail-trial
AsHost "refusal-user-disabled" refusal
Enable-LocalUser hn-jail-trial
Stop-Service seclogon -Force; Set-Service seclogon -StartupType Disabled
# The administrator's helper needs the same service, so the check goes through a scheduled task.
$hostPassword = Get-Content "$dir\secret\host-password"
Section "refusal-no-seclogon"
Set-Content "$dir\cfg\refusal.cmd" "$dir\trial.exe refusal > $dir\cfg\no-seclogon.txt 2>&1"
Native icacls "$dir\cfg" /grant "hn-host-trial:(OI)(CI)M" /q
try {
  # Tasks with a stored password need the batch logon right, which a standard user does not have here.
  secedit /export /cfg "$env:TEMP\rights.inf" /areas USER_RIGHTS | Out-Null
  $sid = (Get-LocalUser hn-host-trial).SID.Value
  (Get-Content "$env:TEMP\rights.inf") -replace '^(SeBatchLogonRight.*)$', "`$1,*$sid" | Set-Content "$env:TEMP\rights.inf"
  secedit /configure /db "$env:TEMP\rights.sdb" /cfg "$env:TEMP\rights.inf" /areas USER_RIGHTS | Out-Null
  Register-ScheduledTask -TaskName hn-refusal -User hn-host-trial -Password $hostPassword -Action (New-ScheduledTaskAction -Execute cmd.exe -Argument "/c $dir\cfg\refusal.cmd") | Out-Null
  Start-ScheduledTask hn-refusal
  Start-Sleep 15
  Get-Content "$dir\cfg\no-seclogon.txt" | Write-Host
} catch { Write-Host "not tested: $_" }
Set-Service seclogon -StartupType Manual

AsHost "rest" rest "$dir\bun-probe.exe"
exit 0
}
AsHost "table" table user write full strict appc
$text = Get-Content "$dir\table.txt" -Raw
if ($env:GITHUB_STEP_SUMMARY -and $text -match "(?s)TABLE\r?\n(.*?)END") { Add-Content $env:GITHUB_STEP_SUMMARY $Matches[1] }
if ($text -notmatch "TABLE") { throw "The table did not finish." }
Section "filters that also name anonymous threads"
Native "$dir\trial.exe" wfp-remove
Native "$dir\trial.exe" wfp-add "(A;;CC;;;AN)"
AsHost "table-anonymous" table strict
