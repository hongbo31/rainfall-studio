#Requires -Version 7.0
# The client invokes this bundled helper with -DataRoot. Build scripts dot-source the lock and registration.
[CmdletBinding()]
param([string]$DataRoot, [string]$CurrentBrowserFingerprint, [string]$BrowserWorkspace, [string]$BrowserSnapshot)

. (Join-Path $PSScriptRoot 'Build-QaArtifactRetention.ps1')
. (Join-Path $PSScriptRoot 'Browser-ArtifactRetention.ps1')
. (Join-Path $PSScriptRoot 'Build-OutputRetention.ps1')
. (Join-Path $PSScriptRoot 'Build-UpdateTrialRetention.ps1')
. (Join-Path $PSScriptRoot 'Build-FixtureRetention.ps1')

function Get-RainfallSourceBuildRoot([string]$SourceRoot) {
  $source = Get-RainfallAbsolutePath $SourceRoot
  Join-Path (Split-Path -Parent $source) ((Split-Path -Leaf $source) + '-build')
}

function Get-RainfallBrowserDataRoot([string]$SourceRoot) {
  Join-Path (Split-Path -Parent $SourceRoot) ((Split-Path -Leaf $SourceRoot) + '-browser-dev/data')
}

function Open-RainfallBuildLock([string]$BuildRoot, [int]$WaitSeconds = 0) {
  $lock = Join-Path $BuildRoot 'build.lock'
  Assert-RainfallPhysicalPath $lock
  $deadline = [datetime]::UtcNow.AddSeconds($WaitSeconds)
  while ($true) {
    try { return [IO.File]::Open($lock, [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None) }
    catch [IO.IOException] {
      if (($_.Exception.HResult -band 0xffff) -notin @(32, 33) -or [datetime]::UtcNow -ge $deadline) { throw }
      Start-Sleep -Milliseconds 200
    }
  }
}

function Register-RainfallBuildCacheSource([string]$SourceRoot, [string]$LauncherRoot) {
  $source = Get-RainfallAbsolutePath $SourceRoot
  $registration = Join-Path $LauncherRoot 'build-cache-source.json'
  Assert-RainfallPhysicalPath $registration
  [void][IO.Directory]::CreateDirectory($LauncherRoot)
  $temporary = $registration + '.' + [guid]::NewGuid().ToString('N')
  try {
    [IO.File]::WriteAllText($temporary, (ConvertTo-Json -Compress @{ format = 1; sourceRoot = $source }))
    [IO.File]::Move($temporary, $registration, $true)
  } finally {
    [IO.File]::Delete($temporary)
  }
}

function Test-RainfallBuildWorkRunning([string]$BuildRoot, $Processes) {
  $prefix = $BuildRoot + [IO.Path]::DirectorySeparatorChar
  foreach ($process in $Processes) {
    if ($process.ProcessId -eq $PID) { continue }
    foreach ($value in @($process.ExecutablePath, $process.CommandLine)) {
      if ($value -and $value.Replace('/', '\').Contains($prefix, [StringComparison]::OrdinalIgnoreCase)) { return $true }
    }
    if ($process.CommandLine -match '(?i)^(?:"(?:[^"]*[\\/])?node(?:\.exe)?"|(?:[^\s"]*[\\/])?node(?:\.exe)?)\s+.*(?:--test\b|\b(?:build|package)-desktop\.mjs\b|\belectron-forge\b|(?:\b(?:test|check|verify|benchmark)-|acceptance|verification|smoke|[-.]qa)[^\s"\\/]*\.[cm]?js\b)' -or
        $process.CommandLine -match '(?i)^(?:"(?:[^"]*[\\/])?pwsh(?:\.exe)?"|(?:[^\s"]*[\\/])?pwsh(?:\.exe)?)\s+(?:(?:-NoLogo|-NoProfile|-NonInteractive|-ExecutionPolicy\s+\S+)\s+)*-File\s+[^\r\n]*\bBuild-Latest\.ps1\b') {
      return $true
    }
  }
  return $false
}

function Get-RainfallScopedBrowserQaRoot([string]$BuildRoot, [string]$BrowserWorkspace, $Process) {
  if (!$Process.ExecutablePath -or !$Process.CommandLine -or (Split-Path -Leaf $Process.ExecutablePath) -ine 'electron.exe') { return }
  $runtimeRoot = Join-Path $BrowserWorkspace 'runtime'
  $exe = Get-RainfallAbsolutePath $Process.ExecutablePath
  if (!(Test-RainfallRetentionChild $runtimeRoot $exe)) { return }
  $relative = [IO.Path]::GetRelativePath($runtimeRoot, $exe)
  if ($relative -notmatch '^win32-x64-24\.\d+\.\d+-[a-f0-9]{16}\\node_modules\\electron\\dist\\electron\.exe$') { return }
  $pattern = [regex]::Escape($BuildRoot + '\') + '(?<name>[^\\/":*?<>|\r\n]+)\\'
  $matches = [regex]::Matches($Process.CommandLine.Replace('/', '\'), $pattern, [Text.RegularExpressions.RegexOptions]::IgnoreCase)
  $names = @($matches | ForEach-Object { $_.Groups['name'].Value } | Select-Object -Unique)
  if ($names.Count -ne 1 -or (Test-RainfallQaReservedName $names[0])) { return }
  $path = Join-Path $BuildRoot $names[0]
  if (Test-Path -LiteralPath $path -PathType Container) {
    (Get-RainfallArtifactChild $BuildRoot $path).FullName
  }
}

function Invoke-RainfallBuildCacheRetention {
  param([string]$SourceRoot, [string]$ActiveDataRoot, [string]$LauncherRoot,
    [string]$CurrentFingerprint, [string]$BrowserWorkspace, [string]$BrowserSnapshot,
    [datetime]$Now = [datetime]::UtcNow, $Protection, [switch]$OnlyAgedArtifacts)

  $report = [ordered]@{ status = 'skipped'; cacheBytes = 0L; browserCachesRemoved = 0; errors = 0 }
  if (![IO.Path]::IsPathFullyQualified($SourceRoot) -or ![IO.Path]::IsPathFullyQualified($ActiveDataRoot)) {
    return [pscustomobject]$report
  }
  Assert-RainfallPhysicalPath $SourceRoot
  Assert-RainfallPhysicalPath $ActiveDataRoot
  Assert-RainfallPhysicalPath (Get-RainfallBrowserDataRoot $SourceRoot)
  if (!(Test-Path -LiteralPath (Join-Path $SourceRoot 'Start-Rainfall-Browser.bat') -PathType Leaf) -or
      !(Test-Path -LiteralPath (Join-Path $SourceRoot 'Build-Latest.ps1') -PathType Leaf)) { return [pscustomobject]$report }
  $root = Get-RainfallSourceBuildRoot $SourceRoot
  if (!$BrowserWorkspace) { $BrowserWorkspace = Split-Path -Parent (Get-RainfallBrowserDataRoot $SourceRoot) }
  Assert-RainfallPhysicalPath $root
  if (!(Test-Path -LiteralPath $root -PathType Container)) { return [pscustomobject]$report }
  try { $lock = Open-RainfallBuildLock $root }
  catch [IO.IOException] { $report.status = 'busy'; return [pscustomobject]$report }
  try {
    if ($null -eq $Protection) { $Protection = Get-RainfallArtifactProtection -LauncherRoot $LauncherRoot }
    if ($null -eq $Protection.Paths -or $null -eq $Protection.Processes) { throw 'Incomplete build cache protection.' }
    $scopedQa = [Collections.Generic.List[string]]::new()
    foreach ($process in $Protection.Processes) {
      if (!(Test-RainfallBuildWorkRunning $root @($process))) { continue }
      $scope = Get-RainfallScopedBrowserQaRoot $root $BrowserWorkspace $process
      if (!$scope) { $report.status = 'busy'; return [pscustomobject]$report }
      $scopedQa.Add($scope)
    }
    $protection = [pscustomobject]@{
      Paths = @($Protection.Paths) + @($ActiveDataRoot, (Get-RainfallAbsolutePath $SourceRoot), $LauncherRoot) + $scopedQa.ToArray()
      Processes = @($Protection.Processes)
      Commits = @($Protection.Commits)
    }
    foreach ($protected in $Protection.Paths) { Assert-RainfallPhysicalPath $protected }
    $report.status = 'done'
    $packageAndQa = New-RainfallRemovalMeasurement $root
    try {
      $report.updateTrials = Invoke-RainfallUpdateTrialRetention -BuildRoot $root -Now $Now -Protection $protection -CombinedMeasurement $packageAndQa
      $report.errors += $report.updateTrials.errors
    } catch { $report.errors++; $report.updateTrialError = $_.Exception.Message }
    try {
      $report.buildOutputs = Invoke-RainfallBuildOutputRetention $root ($Now.ToUniversalTime().AddDays(-7)) $protection $packageAndQa
      $report.errors += $report.buildOutputs.errors
    } catch { $report.errors++ }
    try {
      $report.qaArtifacts = Invoke-RainfallQaArtifactRetention -BuildRoot $root -Now $Now -Protection $protection -CombinedMeasurement $packageAndQa
      $report.errors += $report.qaArtifacts.errors
    } catch { $report.errors++ }
    try {
      $report.fixtures = Invoke-RainfallFixtureRetention -BuildRoot $root -Protection $protection `
        -Cutoff ($Now.ToUniversalTime().AddDays(-7)) -CombinedMeasurement $packageAndQa
      $report.errors += $report.fixtures.errors
    } catch { $report.errors++; $report.fixtureError = $_.Exception.Message }
    $report.packageAndQaSpace = Get-RainfallRemovalMeasurement $packageAndQa
    $browserLock = $null
    try {
      if ([IO.Path]::IsPathFullyQualified($BrowserWorkspace) -and
          !(Test-RainfallPathOverlap $BrowserWorkspace $SourceRoot) -and !(Test-RainfallPathOverlap $BrowserWorkspace $root) -and
          (Test-Path -LiteralPath $BrowserWorkspace -PathType Container)) {
        try { $browserLock = Open-RainfallBrowserRuntimeLock $BrowserWorkspace }
        catch [IO.IOException] { $report.status = 'busy' }
        if ($browserLock) {
          try {
            $processLines = @($protection.Processes | ForEach-Object { @($_.CommandLine, $_.ExecutablePath) } | Where-Object { $_ })
            $lockfile = Join-Path $SourceRoot 'package-lock.json'
            Assert-RainfallPhysicalPath $lockfile
            $currentLockHash = if (Test-Path -LiteralPath $lockfile -PathType Leaf) {
              (Get-FileHash -LiteralPath $lockfile -Algorithm SHA256).Hash.ToLowerInvariant()
            }
            $report.browserArtifacts = Invoke-RainfallBrowserArtifactRetention -Workspace $BrowserWorkspace -CurrentSnapshot $BrowserSnapshot `
              -CurrentLockHash $currentLockHash -Now ([DateTimeOffset]$Now) -ProcessCommandLines $processLines -ProtectedPaths $protection.Paths
            $report.errors += $report.browserArtifacts.errors
          } finally { $browserLock.Dispose() }
        }
      }
    } catch { $report.errors++ }
    if ($scopedQa.Count) { return [pscustomobject]$report }
    $cache = Join-Path $root 'cache'
    if ($OnlyAgedArtifacts) {
      # A scoped browser QA job can still be using shared downloads. Only the idle
      # scheduled pass may expire them, after an independently verified delivery.
      try {
        $cutoff = $Now.ToUniversalTime().AddDays(-7)
        if ([IO.Directory]::Exists($cache) -and (Get-RainfallCompletedUpdateRelease $root)) {
          $report.cacheBytes = Remove-RainfallBuildCaches $cache (Join-Path $root 'out') $protection -Cutoff $cutoff 3>$null
        }
      } catch { $report.errors++; $report.cacheError = $_.Exception.Message }
      return [pscustomobject]$report
    }
    try { $report.cacheBytes = Remove-RainfallBuildCaches $cache (Join-Path $root 'out') $protection 3>$null }
    catch { $report.errors++ }
    $preview = Join-Path $root 'browser-preview-builds'
    try {
      Assert-RainfallPhysicalPath $preview
      if (!(Test-Path -LiteralPath $preview -PathType Container)) { return [pscustomobject]$report }
      $activeFingerprints = @($CurrentFingerprint)
      foreach ($process in $Protection.Processes) {
        if ($process.CommandLine -match '(?i)(?:^|\s)--rainfall-browser-build-fingerprint=([a-f0-9]{64})(?:\s|$)') {
          $activeFingerprints += $Matches[1]
        }
      }
      foreach ($entry in Get-ChildItem -LiteralPath $preview -Directory -Force) {
        if ($entry.Name -cmatch '^[0-9a-f]{64}$') {
          $fingerprint = $entry.Name
          $staging = $false
        } elseif ($entry.Name -cmatch '^\.building-([0-9a-f]{64})-[0-9a-f]{32}$') {
          $fingerprint = $Matches[1]
          $staging = $true
        } else { continue }
        if ($fingerprint -in $activeFingerprints) { continue }
        try {
          $item = Get-RainfallArtifactChild $preview $entry.FullName
          if (Test-RainfallArtifactProtected $item.FullName $protection) { continue }
          $names = @(Get-ChildItem -LiteralPath $item.FullName -Force | ForEach-Object Name)
          if (@($names | Where-Object { $_ -notin @('.build-ready', 'build') }).Count -or
              (!$staging -and $names.Count -ne 2)) { continue }
          if ('build' -in $names -and !(Test-Path -LiteralPath (Join-Path $item.FullName 'build') -PathType Container)) { continue }
          if ('.build-ready' -in $names) {
            $marker = Get-RainfallArtifactChild $item.FullName (Join-Path $item.FullName '.build-ready')
            if ($marker.PSIsContainer -or $marker.Length -gt 128 -or
                (Get-Content -LiteralPath $marker.FullName -Raw).Trim() -cne $fingerprint) { continue }
          }
          $files = @(Get-RainfallArtifactFiles $item)
          if (Test-RainfallCacheHasData $item.FullName $files) { continue }
          $item = Get-RainfallArtifactChild $preview $item.FullName
          Remove-Item -LiteralPath $item.FullName -Recurse -Force -ErrorAction Stop
          $report.browserCachesRemoved++
        } catch { $report.errors++ }
      }
    } catch { $report.errors++ }
    [pscustomobject]$report
  } finally { $lock.Dispose() }
}

if ($MyInvocation.InvocationName -ne '.') {
  $ErrorActionPreference = 'Stop'
  $launcher = Join-Path $env:LOCALAPPDATA 'RainfallStudioLauncher'
  $registration = Join-Path $launcher 'build-cache-source.json'
  Assert-RainfallPhysicalPath $registration
  if (!(Test-Path -LiteralPath $registration -PathType Leaf)) { return }
  $source = Get-Content -LiteralPath $registration -Raw | ConvertFrom-Json
  if ($source.format -ne 1 -or $source.sourceRoot -isnot [string]) { return }
  Invoke-RainfallBuildCacheRetention -SourceRoot $source.sourceRoot -ActiveDataRoot $DataRoot -LauncherRoot $launcher `
    -CurrentFingerprint $CurrentBrowserFingerprint -BrowserWorkspace $BrowserWorkspace -BrowserSnapshot $BrowserSnapshot |
    ConvertTo-Json -Compress -Depth 5
}
