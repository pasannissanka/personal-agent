# Opens the installed app, waits until its window says a text, writes what it says to a file and ends the app. Reads the
# window as a screen reader does, so it has to run in the session of the user.
param([string]$App, [string]$Text, [string]$Out)
$ErrorActionPreference = 'Stop'
$said = @()
try {
  Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
  $automation = [System.Windows.Automation.AutomationElement]
  $scope = [System.Windows.Automation.TreeScope]
  $all = [System.Windows.Automation.Condition]::TrueCondition
  $run = Start-Process $App -PassThru
  $null = $run.Handle
  $ours = [System.Windows.Automation.PropertyCondition]::new($automation::ProcessIdProperty, $run.Id)
  $end = (Get-Date).AddMinutes(2)
  while ($said -notcontains $Text -and -not $run.HasExited -and (Get-Date) -lt $end) {
    Start-Sleep -Milliseconds 500
    try {
      $said = @(foreach ($window in $automation::RootElement.FindAll($scope::Children, $ours)) {
        foreach ($part in $window.FindAll($scope::Subtree, $all)) { $part.Current.Name }
      })
    } catch {
      $said = @("$_") # A part went away meanwhile. Else the next look fails in the same way.
    }
  }
  if ($run.HasExited) { $said += "the app ended with $($run.ExitCode)" }
} catch {
  $said += "$_"
} finally {
  if ($run -and -not $run.HasExited) { $run.Kill(); $run.WaitForExit() }
  # Whoever waits for the file finds all of it there.
  $said | Where-Object { $_ } | Out-File "$Out.part" -Encoding utf8
  Move-Item "$Out.part" $Out -Force
}
