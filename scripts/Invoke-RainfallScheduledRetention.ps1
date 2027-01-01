#Requires -Version 7.0
[CmdletBinding()]
param([switch]$Install, [switch]$UserStartup, [switch]$Watch, [string]$PowerShellPath,
  [switch]$DeferUntilNextDay)

$ErrorActionPreference = 'Stop'
if ($DeferUntilNextDay -and (!$Watch -or $Install)) { throw 'Deferred startup requires watch mode.' }
. (Join-Path $PSScriptRoot 'Build-CacheRetention.ps1')
$source = Get-RainfallAbsolutePath (Join-Path $PSScriptRoot '..')
$launcher = Join-Path $env:LOCALAPPDATA 'RainfallStudioLauncher'
$registration = Join-Path $launcher 'build-cache-source.json'
$statusFile = Join-Path $launcher 'build-retention-status.json'
$taskName = 'Rainfall Studio - 7-day artifact retention'
foreach ($file in @($source,$registration,$statusFile,$PSCommandPath)) { Assert-RainfallPhysicalPath $file }

if ($Install) {
  if (!$PowerShellPath) {
    $portable = Join-Path (Split-Path -Parent (Get-RainfallBrowserDataRoot $source)) 'tools/pwsh/pwsh.exe'
    $PowerShellPath = if (Test-Path -LiteralPath $portable -PathType Leaf) { $portable } else { Join-Path $PSHOME 'pwsh.exe' }
  }
  if (![IO.Path]::IsPathFullyQualified($PowerShellPath) -or !(Test-Path -LiteralPath $PowerShellPath -PathType Leaf)) {
    throw 'PowerShell 7 must be an existing absolute executable path.'
  }
  Assert-RainfallPhysicalPath $PowerShellPath
  if (Test-Path -LiteralPath $registration -PathType Leaf) {
    $existing = Get-Content -LiteralPath $registration -Raw | ConvertFrom-Json
    if ($existing.format -ne 1 -or $existing.sourceRoot -ne $source) { throw 'A different source workspace is registered.' }
  } else { Register-RainfallBuildCacheSource $source $launcher }

  if ($UserStartup) {
    $startup = [Environment]::GetFolderPath('Startup')
    if (!$startup -or !(Test-Path -LiteralPath $startup -PathType Container)) { throw 'The user Startup folder is unavailable.' }
    $scriptFile = Join-Path $startup 'Rainfall Studio Artifact Retention.vbs'
    $wscript = Join-Path $env:SystemRoot 'System32/wscript.exe'
    Assert-RainfallPhysicalPath $scriptFile
    Assert-RainfallPhysicalPath $wscript
    if (!(Test-Path -LiteralPath $wscript -PathType Leaf)) { throw 'Windows Script Host is unavailable.' }
    if (Test-Path -LiteralPath $scriptFile) {
      $previous = Get-Content -LiteralPath $scriptFile -Raw
      if (!$previous.StartsWith("' Rainfall Studio artifact retention") -or !$previous.Contains($PSCommandPath)) {
        throw 'The user startup entry belongs to another workspace.'
      }
    }
    $command = '"{0}" -NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -File "{1}" -Watch' -f $PowerShellPath,$PSCommandPath
    $body = @"
' Rainfall Studio artifact retention
Set shell = CreateObject("WScript.Shell")
shell.Run "$( $command.Replace('"','""') )", 0, False
"@
    $stagedStartup = "$scriptFile.$([guid]::NewGuid().ToString('N')).tmp"
    try {
      [IO.File]::WriteAllText($stagedStartup, $body, [Text.Encoding]::Unicode)
      [IO.File]::Move($stagedStartup, $scriptFile, $true)
    } finally { [IO.File]::Delete($stagedStartup) }
    Start-Process -FilePath $wscript -ArgumentList @('//B','//Nologo',('"{0}"' -f $scriptFile)) -WindowStyle Hidden
    [pscustomobject]@{ taskName = $taskName; startupEntry = $scriptFile }
    return
  }

  $existingTask = Get-ScheduledTask -TaskName $taskName -TaskPath '\' -ErrorAction SilentlyContinue
  if ($existingTask -and !($existingTask.Actions.Arguments -like "*$PSCommandPath*")) {
    throw 'The scheduled task name is in use by another workspace.'
  }
  $account = [Security.Principal.WindowsIdentity]::GetCurrent().Name
  $principal = New-ScheduledTaskPrincipal -UserId $account -LogonType Interactive -RunLevel Limited
  $zone = [TimeZoneInfo]::FindSystemTimeZoneById('China Standard Time')
  $midnight = [TimeZoneInfo]::ConvertTime([DateTimeOffset]::UtcNow, $zone).Date.AddDays(1)
  $nextUtc = [TimeZoneInfo]::ConvertTimeToUtc($midnight, $zone)
  $daily = New-ScheduledTaskTrigger -Daily -At $nextUtc.ToLocalTime()
  $daily.StartBoundary = $nextUtc.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", [Globalization.CultureInfo]::InvariantCulture)
  $logon = New-ScheduledTaskTrigger -AtLogOn -User $account
  $action = New-ScheduledTaskAction -Execute $PowerShellPath -WorkingDirectory $source `
    -Argument ('-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -File "{0}"' -f $PSCommandPath)
  $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew `
    -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([timespan]::FromHours(1)) `
    -RestartCount 12 -RestartInterval ([timespan]::FromMinutes(5))
  Register-ScheduledTask -TaskName $taskName -Action $action -Trigger @($daily,$logon) -Settings $settings -Principal $principal `
    -Description 'Checks Rainfall Studio owned artifacts at Beijing midnight and at sign-in. Preserves active workspaces and rollback copies.' -Force
  return
}

function Invoke-ScheduledArtifactSweep {
  $report = [ordered]@{ status = 'skipped'; startedAtUtc = [datetime]::UtcNow; pid = $PID;
    mode = $(if ($Watch) { 'user-startup' } else { 'task' }); details = $null }
  try {
    Assert-RainfallPhysicalPath $registration
    $registered = Get-Content -LiteralPath $registration -Raw | ConvertFrom-Json
    if ($registered.format -ne 1 -or $registered.sourceRoot -ne $source) { throw 'The scheduled workspace no longer matches the registered source.' }
    $dataRoot = Get-RainfallBrowserDataRoot $source
    $pointer = Join-Path $launcher 'verified-desktop.json'
    Assert-RainfallPhysicalPath $pointer
    if (Test-Path -LiteralPath $pointer -PathType Leaf) {
      $delivery = Get-Content -LiteralPath $pointer -Raw | ConvertFrom-Json
      if ($delivery.validation -ne 'accepted' -or $delivery.dataRoot -isnot [string] -or
          ![IO.Path]::IsPathFullyQualified($delivery.dataRoot)) { throw 'The desktop data root could not be verified.' }
      $dataRoot = $delivery.dataRoot
    }
    $sweep = Invoke-RainfallBuildCacheRetention -SourceRoot $source -ActiveDataRoot $dataRoot -LauncherRoot $launcher -OnlyAgedArtifacts
    if ($sweep.status -eq 'done' -and $delivery.browserDataRoot) {
      $workspace = Split-Path -Parent (Get-RainfallBrowserDataRoot $source)
      $node = Join-Path $workspace 'tools/node/node.exe'
      $helper = Join-Path $source 'scripts/retain-fanqie-prepared.mjs'
      Assert-RainfallPhysicalPath $node
      Assert-RainfallPhysicalPath $helper
      if (Test-Path -LiteralPath $node -PathType Leaf) {
        $output = & $node --disable-warning=ExperimentalWarning $helper --clean
        if ($LASTEXITCODE -ne 0) { throw 'Fanqie prepared material cleanup incomplete.' }
        $sweep | Add-Member -NotePropertyName fanqiePrepared -NotePropertyValue ($output | ConvertFrom-Json)
      }
    }
    $report.details = $sweep
    $report.status = if ($sweep.errors) { 'incomplete' } else { $sweep.status }
  } catch {
    $report.status = 'error'
    $report.error = $_.Exception.Message
  }
  $report.finishedAtUtc = [datetime]::UtcNow
  $temporary = "$statusFile.$([guid]::NewGuid().ToString('N')).tmp"
  $json = $report | ConvertTo-Json -Depth 7
  try {
    Assert-RainfallPhysicalPath $statusFile
    [IO.File]::WriteAllText($temporary, $json)
    [IO.File]::Move($temporary, $statusFile, $true)
  } finally { [IO.File]::Delete($temporary) }
  [pscustomobject]$report
}

if (!$Watch) {
  $result = Invoke-ScheduledArtifactSweep
  $result | ConvertTo-Json -Depth 7
  if ($result.status -ne 'done') { exit 1 }
  return
}

$watchPath = Join-Path $launcher 'build-retention-watch.lock'
Assert-RainfallPhysicalPath $watchPath
try { $watchLock = [IO.File]::Open($watchPath,'OpenOrCreate','ReadWrite','None') }
catch [IO.IOException] {
  if (($_.Exception.HResult -band 0xffff) -in @(32,33)) { return }
  throw
}
try {
  $startupFile = Join-Path ([Environment]::GetFolderPath('Startup')) 'Rainfall Studio Artifact Retention.vbs'
  $lastDay = $null
  if ($DeferUntilNextDay -and (Test-Path -LiteralPath $startupFile -PathType Leaf)) {
    $lastDay = Get-RainfallBeijingRetentionDay ([DateTimeOffset]::UtcNow)
    $loadedScripts = [ordered]@{}
    foreach ($name in 'Build-CacheRetention.ps1', 'Build-ArtifactRetention.ps1', 'Build-OutputRetention.ps1', 'Build-QaArtifactRetention.ps1', 'Build-UpdateTrialRetention.ps1', 'Build-FixtureRetention.ps1') {
      $loadedScripts[$name] = (Get-FileHash -LiteralPath (Join-Path $PSScriptRoot $name)).Hash
    }
    [pscustomobject]@{ status = 'waiting-for-next-beijing-day'; pid = $PID; deferredDay = $lastDay;
      loadedScripts = $loadedScripts } | ConvertTo-Json -Compress -Depth 3
  }
  $retryAt = [DateTimeOffset]::MinValue
  while (Test-Path -LiteralPath $startupFile -PathType Leaf) {
    $now = [DateTimeOffset]::UtcNow
    $day = Get-RainfallBeijingRetentionDay $now
    if ($day -ne $lastDay -and $now -ge $retryAt) {
      try {
        $result = Invoke-ScheduledArtifactSweep
        if ($result.status -eq 'done') { $lastDay = $day }
      } catch {
        Write-Warning $_.Exception.Message
      } finally { $retryAt = [DateTimeOffset]::UtcNow.AddMinutes(5) }
    }
    Start-Sleep -Seconds 30
  }
} finally { $watchLock.Dispose() }
