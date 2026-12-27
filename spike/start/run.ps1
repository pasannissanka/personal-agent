$root = 'C:\hn-trial'; $out = "$root\out\probe.txt"
icacls $root /grant 'Users:(OI)(CI)M' /q | Out-Null
$pw = 'Aa1!' + [guid]::NewGuid().ToString('N'); Write-Host "::add-mask::$pw"
$secure = ConvertTo-SecureString $pw -AsPlainText -Force
New-LocalUser hnuser -Password $secure | Out-Null
Add-LocalGroupMember Users hnuser -ErrorAction SilentlyContinue
Add-LocalGroupMember 'Remote Desktop Users' hnuser
$cred = [pscredential]::new("$env:COMPUTERNAME\hnuser", $secure)
function As-User($what) {
  "`n=== as hnuser: $what"
  Start-Process powershell.exe "-NoProfile -ExecutionPolicy Bypass -Command & $root\user.ps1 $what *> $root\out\$what.txt" -Credential $cred -LoadUserProfile -WorkingDirectory $root -Wait -WindowStyle Hidden
  Get-Content "$root\out\$what.txt"
}
$script:seen = 0
function Probes($title) {
  "`n=== $title"
  $all = @(Get-Content $out -ErrorAction SilentlyContinue)
  $all | Select-Object -Skip $script:seen; $script:seen = $all.Count
}
function Alive($title) {
  "`n=== alive $title"
  foreach ($l in Get-Content $out) { $j = $l | ConvertFrom-Json; if (Get-Process -Id $j.pid -ErrorAction SilentlyContinue | Where-Object Name -eq probe) { "$($j.label) $($j.pid)" } }
}
function Rights($names) {
  $sid = (Get-LocalUser hnuser).SID.Value
  secedit /export /cfg "$root\sec.inf" /areas USER_RIGHTS | Out-Null
  $t = Get-Content "$root\sec.inf"
  foreach ($n in $names) { if ($t -match "^$n") { $t = $t -replace "^($n = .*)$", "`$1,*$sid" } else { $t = $t -replace '^\[Privilege Rights\]$', "[Privilege Rights]`r`n$n = *$sid" } }
  Set-Content "$root\sec.inf" $t -Encoding Unicode
  secedit /configure /db "$root\sec.sdb" /cfg "$root\sec.inf" /areas USER_RIGHTS | Select-Object -Last 2
}
[Environment]::OSVersion.VersionString; query session
As-User setup; Probes 'after setup'
As-User files
As-User s4u; Probes 'S4U, nobody logged in, no extra right'

"`n=== templates and services by the administrator"
sc.exe create hnuserown type= userown start= auto binPath= "$root\v1\starter.exe service per-user-service $out stay"
sc.exe create hnreal obj= '.\hnuser' binPath= "$root\v1\starter.exe service real-service $out stay"
sc.exe start hnreal | Select-String 'FAILED|STATE|error|logon'
sc.exe config hnreal obj= '.\hnuser' password= $pw | Select-String 'SUCCESS|FAILED'
sc.exe start hnreal | Select-String 'FAILED|STATE|error|logon'
Rights 'SeServiceLogonRight', 'SeBatchLogonRight'
sc.exe start hnreal | Select-String 'FAILED|STATE|error|logon'
Start-Sleep 12; Probes 'real service with a password, nobody logged in'
As-User s4u; Probes 'S4U with the batch right, nobody logged in'

"`n=== log hnuser in over RDP to this machine"
Set-ItemProperty 'HKLM:\System\CurrentControlSet\Control\Terminal Server' fDenyTSConnections 0
Start-Service TermService
New-Item 'HKCU:\Software\Microsoft\Terminal Server Client' -Force | Out-Null
Set-ItemProperty 'HKCU:\Software\Microsoft\Terminal Server Client' AuthenticationLevelOverride 0 -Type DWord
cmdkey /generic:TERMSRV/127.0.0.2 /user:"$env:COMPUTERNAME\hnuser" /pass:$pw | Out-Null
$rdp = Start-Process mstsc '/v:127.0.0.2 /w:1024 /h:768' -PassThru
foreach ($i in 1..24) { Start-Sleep 5; $s = query session | Select-String 'hnuser'; if ($s) { break } }
query session
Start-Sleep 60; Probes 'a minute after the login'
sc.exe query type= userservice state= all | Select-String 'hnuserown' -Context 0, 3
Start-Sleep 210; Probes 'restarts of the task that ends with 1'
schtasks /query /tn hn-crash /v /fo list | Select-String 'Last Result|Status'
Alive 'before'
"`n=== end the task"; schtasks /end /tn hn-logon; Start-Sleep 3; Alive 'after schtasks /end'
schtasks /run /tn hn-logon; Start-Sleep 12; Probes 'started again'
if ($s) { $id = ($s.Line.Trim() -split '\s+' | Where-Object { $_ -match '^\d+$' })[0]; logoff $id; Start-Sleep 15 }
query session; Alive 'after logoff'
exit 0
