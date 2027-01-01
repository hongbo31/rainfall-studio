#Requires -Version 7.0
param([Parameter(Mandatory)][string]$WorkspaceRoot)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '../scripts/Build-CacheRetention.ps1')

function Assert-That($Condition, [string]$Message) {
  if (!$Condition) { throw $Message }
}

$fixture = Join-Path (Get-RainfallAbsolutePath $WorkspaceRoot) ('build-cache-retention-' + [guid]::NewGuid().ToString('N'))
$source = Join-Path $fixture 'studio'
$root = Get-RainfallSourceBuildRoot $source
$data = Get-RainfallBrowserDataRoot $source
$launcher = Join-Path $fixture 'launcher'
$preview = Join-Path $root 'browser-preview-builds'
$current = 'a' * 64
$ready = 'b' * 64
$rollback = 'c' * 64
$linked = 'd' * 64
$fresh = 'e' * 64
$unknown = 'f' * 64
$otherActive = '1' * 64
$containsBackup = '2' * 64
$staging = '.building-' + ('3' * 64) + '-' + [guid]::NewGuid().ToString('N')

function Add-FixtureFile([string]$File, [string]$Value = 'fixture') {
  [void][IO.Directory]::CreateDirectory((Split-Path -Parent $File))
  Set-Content -LiteralPath $File -Value $Value
}

try {
  Add-FixtureFile (Join-Path $source 'Start-Rainfall-Browser.bat')
  Add-FixtureFile (Join-Path $source 'Build-Latest.ps1')
  $keep = @(
    (Join-Path $data 'production/library.sqlite')
    (Join-Path $data 'credentials/vault')
    (Join-Path $data 'browser-sessions/accounts/account/Preferences')
    (Join-Path $root 'out/RainfallStudio.zip')
    (Join-Path $root 'backup/library.sqlite')
    (Join-Path $root 'managed-qa/run.log')
    (Join-Path $root 'cache/downloads/personal.zip')
    (Join-Path $root 'cache/downloads/personal.zip.sample')
    (Join-Path $root 'cache/electron/rollback.exe')
    (Join-Path $preview "$containsBackup/build/backup/library.sqlite")
  )
  foreach ($file in $keep) { Add-FixtureFile $file }
  $download = Join-Path $root 'cache/downloads/node-v24.14.0-win-x64.zip'
  $disposableFiles = @(
    $download
    (Join-Path $root 'cache/downloads/chrome-win64.zip')
    (Join-Path $root 'cache/downloads/7z2601-x64.exe')
    (Join-Path $root 'cache/downloads/PowerShell-7.6.6-win-x64.zip.curl')
    (Join-Path $root 'cache/downloads/PowerShell-7.6.6-win-x64.zip.sample')
    (Join-Path $root 'cache/downloads/PowerShell-7.6.6-win-x64.zip.fresh')
    (Join-Path $root 'cache/downloads/PowerShell-7.6.6-win-x64.zip')
    (Join-Path $root 'cache/npm/_cacache/index')
    (Join-Path $root 'cache/npm/_logs/install.log')
    (Join-Path $root 'cache/npm/_update-notifier-last-checked')
  )
  foreach ($file in $disposableFiles) { Add-FixtureFile $file }
  foreach ($fingerprint in @($current, $ready, $rollback, $linked, $fresh, $unknown, $otherActive, $containsBackup)) {
    $folder = Join-Path $preview $fingerprint
    Add-FixtureFile (Join-Path $folder 'build/main.cjs')
    Add-FixtureFile (Join-Path $folder '.build-ready') $(if ($fingerprint -eq $unknown) { 'wrong marker' } else { $fingerprint })
  }
  Add-FixtureFile (Join-Path $preview "$staging/build/main.cjs")
  $junction = Join-Path $preview "$linked/build/external"
  New-Item -ItemType Junction -Path $junction -Target $data | Out-Null
  Register-RainfallBuildCacheSource $source $launcher
  $registered = Get-Content -LiteralPath (Join-Path $launcher 'build-cache-source.json') -Raw | ConvertFrom-Json
  Assert-That ($registered.format -eq 1 -and $registered.sourceRoot -eq $source) 'Source lookup was not registered.'
  $protection = @{
    Paths = @((Join-Path $preview $rollback), (Join-Path $root 'cache/electron/rollback.exe'))
    Processes = @()
  }
  $options = @{ SourceRoot = $source; ActiveDataRoot = $data; LauncherRoot = $launcher
    CurrentFingerprint = $current; Protection = $protection }

  $oversize = Join-Path $root 'rainfall-fanqie-download-A1b2C3/downloads/素素_陈白_狐_国语苦情/压缩版权材料_版权证明.zip'
  Add-FixtureFile $oversize
  $stream = [IO.File]::Open($oversize, 'Create', 'Write', 'None')
  try {
    $stream.Write([Text.Encoding]::UTF8.GetBytes('synthetic ZIP'))
    $stream.SetLength(200MB + 1)
  } finally { $stream.Dispose() }
  $time = [datetime]::UtcNow.AddMinutes(1)
  $young = Invoke-RainfallFixtureRetention $root $protection $time.AddDays(-7)
  Assert-That ($young.removed -eq 0 -and (Test-Path -LiteralPath $oversize)) 'Fresh fixture lost.'
  $held = @{ Paths = @($oversize); Processes = @() }
  $guarded = Invoke-RainfallFixtureRetention $root $held $time
  Assert-That ($guarded.removed -eq 0 -and (Test-Path -LiteralPath $oversize)) 'Protected fixture lost.'
  $wrong = Join-Path $root 'rainfall-fanqie-download-A1b2C4/downloads/素素_陈白_狐_国语苦情/压缩版权材料_版权证明.zip'
  Add-FixtureFile $wrong
  $stream = [IO.File]::OpenWrite($wrong)
  try { $stream.SetLength(200MB + 1) } finally { $stream.Dispose() }
  $probe = Join-Path $root 'performance-governance-test/media-range-probe-q4Q4q4/media/sha256/ab/probe.wav'
  Add-FixtureFile $probe
  $pcm = [byte[]]::new(44MB + 44)
  [Convert]::FromHexString('524946462400C00257415645666D7420100000000100010044AC00008858010002001000646174610000C002').CopyTo($pcm, 0)
  $pcm[-1] = 3
  [IO.File]::WriteAllBytes($probe, $pcm)
  $other = Join-Path (Split-Path -Parent $probe) 'unknown.wav'
  $pcm[-1] = 7
  [IO.File]::WriteAllBytes($other, $pcm)
  $pcm = $null
  $aged = Invoke-RainfallBuildCacheRetention @options -Now $time.AddDays(8) -OnlyAgedArtifacts
  Assert-That ($aged.fixtures.removed -eq 2 -and !(Test-Path -LiteralPath $oversize) -and
    !(Test-Path -LiteralPath $probe) -and (Test-Path -LiteralPath $other)) 'Synthetic fixture selection changed.'
  Assert-That ((Test-Path -LiteralPath $wrong) -and (Test-Path -LiteralPath $download)) 'Unverified content or download was removed.'
  $cacheFixture = Join-Path $root 'cache/downloads/chrome-win64.zip'
  # The receipt validator has its own installer, archive and feed tampering suite.
  $idle = & {
    function Get-RainfallCompletedUpdateRelease { [pscustomobject]@{ Preview = 20 } }
    Invoke-RainfallBuildCacheRetention @options -Now $time.AddDays(8) -OnlyAgedArtifacts
  }
  Assert-That ($idle.cacheBytes -gt 0 -and !(Test-Path -LiteralPath $cacheFixture)) 'Idle scheduled pass missed old shared downloads.'
  foreach ($path in $disposableFiles) { Add-FixtureFile $path }
  $cacheRoot = Join-Path $root cache
  $null = Remove-RainfallBuildCaches $cacheRoot (Join-Path $root out) $protection -Cutoff $time.AddDays(-7)
  Assert-That (Test-Path -LiteralPath $cacheFixture) 'Recent download expired.'
  $null = Remove-RainfallBuildCaches $cacheRoot (Join-Path $root out) $protection -Cutoff $time
  Assert-That (!(Test-Path -LiteralPath $cacheFixture)) 'Old managed download persisted.'
  # Re-create only the files expired by the idle pass for the startup test.
  foreach ($path in $disposableFiles) { Add-FixtureFile $path }

  $lock = Open-RainfallBuildLock $root
  try {
    $report = Invoke-RainfallBuildCacheRetention @options
    Assert-That ($report.status -eq 'busy' -and (Test-Path -LiteralPath $download)) 'An active build lock did not defer cleanup.'
  } finally { $lock.Dispose() }
  $protection.Processes = @(@{ ProcessId = 1; CommandLine = 'electron "' + (Join-Path $root 'managed-qa/app').Replace('\','/') + '"' })
  $report = Invoke-RainfallBuildCacheRetention @options
  Assert-That ($report.status -eq 'busy' -and (Test-Path -LiteralPath $download)) 'An active acceptance process did not defer cleanup.'
  $protection.Processes = @(@{ ProcessId = 1; CommandLine = '"node.exe" scripts/desktop-acceptance.mjs' })
  $report = Invoke-RainfallBuildCacheRetention @options
  Assert-That ($report.status -eq 'busy' -and (Test-Path -LiteralPath $download)) 'A relative acceptance command did not defer cleanup.'
  $activeQa = Join-Path $root 'managed-qa'
  $finishedQa = Join-Path $root 'finished-qa'
  Add-FixtureFile (Join-Path $finishedQa 'test-install/manifest.json')
  New-RainfallQaArtifactMarker -BuildRoot $root -Directory $finishedQa | Out-Null
  New-RainfallQaArtifactMarker -BuildRoot $root -Directory $activeQa | Out-Null
  $electron = Join-Path (Split-Path -Parent $data) 'runtime/win32-x64-24.14.0-0123456789abcdef/node_modules/electron/dist/electron.exe'
  $protection.Processes = @(@{ ProcessId = 1; ExecutablePath = $electron; CommandLine = 'electron "' + (Join-Path $activeQa 'app').Replace('\','/') + '"' })
  $report = Invoke-RainfallBuildCacheRetention @options -Now ([datetime]::UtcNow.AddDays(8)) -OnlyAgedArtifacts
  Assert-That ($report.status -eq 'done' -and !(Test-Path -LiteralPath $finishedQa)) 'Scoped QA did not allow unrelated aged test-install cleanup.'
  Assert-That ((Test-Path -LiteralPath $activeQa) -and (Test-Path -LiteralPath $download)) 'The scoped QA run or its shared build cache was deleted.'
  $protection.Processes = @(@{ ProcessId = 1; CommandLine = "electron app --rainfall-browser-build-fingerprint=$otherActive" })

  $report = Invoke-RainfallBuildCacheRetention @options
  Assert-That ($report.status -eq 'done' -and $report.cacheBytes -gt 0 -and $report.browserCachesRemoved -eq 3) 'Idle cleanup did not remove both kinds of cache.'
  foreach ($file in $disposableFiles + @((Join-Path $preview $ready), (Join-Path $preview $fresh), (Join-Path $preview $staging))) {
    Assert-That (!(Test-Path -LiteralPath $file)) "Rebuildable cache remains: $file"
  }
  foreach ($folder in @($current, $rollback, $linked, $unknown, $otherActive, $containsBackup)) {
    Assert-That (Test-Path -LiteralPath (Join-Path $preview $folder)) "Protected preview cache was removed: $folder"
  }
  foreach ($file in $keep) { Assert-That ((Get-Content -LiteralPath $file -Raw).Trim() -eq 'fixture') "Protected file changed: $file" }
  $again = Invoke-RainfallBuildCacheRetention @options
  Assert-That ($again.status -eq 'done' -and $again.cacheBytes -eq 0 -and $again.browserCachesRemoved -eq 0) 'Retry removed further files.'
  Write-Output 'Build cache retention fixture passed.'
} finally {
  if ($junction -and (Test-Path -LiteralPath $junction)) { Remove-Item -LiteralPath $junction -Force }
  if (Test-Path -LiteralPath $fixture) {
    $verifiedFixture = Get-RainfallArtifactChild (Get-RainfallAbsolutePath $WorkspaceRoot) $fixture
    Remove-Item -LiteralPath $verifiedFixture.FullName -Recurse -Force
  }
}
