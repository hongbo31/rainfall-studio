#Requires -Version 7.0
param([Parameter(Mandatory)][string]$WorkspaceRoot,
  [string]$RetentionScript = (Join-Path $PSScriptRoot '../scripts/Build-CacheRetention.ps1'))

$ErrorActionPreference = 'Stop'
. $RetentionScript

function Assert-That($Condition, [string]$Message) { if (!$Condition) { throw $Message } }

$fixture = Join-Path (Get-RainfallAbsolutePath $WorkspaceRoot) ('seven-day-retention-' + [guid]::NewGuid().ToString('N'))
$source = Join-Path $fixture 'studio'
$root = Get-RainfallSourceBuildRoot $source
$data = Get-RainfallBrowserDataRoot $source
$browser = Split-Path -Parent $data
$launcher = Join-Path $fixture 'launcher'
$now = [datetime]::UtcNow
$old = $now.AddDays(-8)
$older = $now.AddDays(-12)

function Write-FixtureFile([string]$File, [string]$Value, [datetime]$Stamp) {
  [void][IO.Directory]::CreateDirectory((Split-Path -Parent $File))
  [IO.File]::WriteAllText($File, $Value)
  (Get-Item -LiteralPath $File).LastWriteTimeUtc = $Stamp
  $File
}

function Write-VerifiedFile([string]$File, [datetime]$Stamp) {
  $null = Write-FixtureFile $File 'verified contents' $Stamp
  $hash = (Get-FileHash -LiteralPath $File).Hash.ToLowerInvariant()
  $null = Write-FixtureFile "$File.sha256" "$hash  $([IO.Path]::GetFileName($File))" $Stamp
  $hash
}

function New-Record([int]$Number, [datetime]$Stamp, [string]$Lane = 'local', [string]$Output = (Join-Path $root 'out')) {
  $id = $Number.ToString('x8')
  $commit = $Number.ToString('x').PadRight(40, 'a')
  $version = "0.12.0-preview.$Number"
  $prefix = "RainfallStudio-$version-$($commit.Substring(0, 12))-win-x64"
  $archive = Join-Path $Output "$prefix.zip"
  $installer = Join-Path $Output "$prefix-Setup.exe"
  $relative = "update-feed/$version-$id"
  $feed = Join-Path $Output $relative
  $full = Join-Path $feed "RainfallStudioClient-0.12.0-preview$Number-full.nupkg"
  $delta = $full.Replace('-full.nupkg', '-delta.nupkg')
  $index = Join-Path $feed 'rainfall-update-delta.json'
  $record = @{
    kind = 'rainfall-studio-verified-build'; id = "rsb-$id"; lane = $Lane; outputDirectory = $Output; sourceCommit = $commit
    archiveName = [IO.Path]::GetFileName($archive); sha256 = Write-VerifiedFile $archive $Stamp
    installerName = [IO.Path]::GetFileName($installer); installerSha256 = Write-VerifiedFile $installer $Stamp; installerVerifiedFiles = 1
    updateFeedDirectory = $relative; updatePackageName = [IO.Path]::GetFileName($full)
    updatePackageSha256 = Write-VerifiedFile $full $Stamp; updateReleasesSha256 = Write-VerifiedFile (Join-Path $feed 'RELEASES') $Stamp
    updateDeltaPackageName = [IO.Path]::GetFileName($delta); updateDeltaPackageSha256 = Write-VerifiedFile $delta $Stamp
    updateDeltaIndexName = [IO.Path]::GetFileName($index); updateDeltaIndexSha256 = Write-VerifiedFile $index $Stamp
    updateDeltaBaseVersion = if ($Number -eq 10) { '0.12.0-preview.5' }; updateDeltaVerifiedFiles = 1
  }
  (Get-Item -LiteralPath $feed).LastWriteTimeUtc = $Stamp
  $null = Write-FixtureFile (Join-Path $root "records/rsb-$id.json") ($record | ConvertTo-Json) $Stamp
  [pscustomobject]@{ Archive = $archive; Installer = $installer; Feed = $feed; Commit = $commit }
}

function New-BuildRun([string]$Id, [long]$Process, [long]$Ticks) {
  $path = Join-Path $root "runs/$Id"
  $null = Write-FixtureFile (Join-Path $path 'rainfall-build-run.json') (@{
    kind = 'rainfall-studio-build-run'; id = $Id; pid = $Process; processStartTicks = $Ticks
  } | ConvertTo-Json) $old
  $null = Write-FixtureFile (Join-Path $path 'setup-check/sample.data') 'unpacked verification' $old
  $item = Get-Item -LiteralPath $path
  $item.CreationTimeUtc = $old
  $item.LastWriteTimeUtc = $old
  (Get-Item -LiteralPath (Join-Path $path 'setup-check')).LastWriteTimeUtc = $old
  $path
}

try {
  $null = Write-FixtureFile (Join-Path $source 'Start-Rainfall-Browser.bat') '' $old
  $null = Write-FixtureFile (Join-Path $source 'Build-Latest.ps1') '' $old
  $null = Write-FixtureFile (Join-Path $data 'production/library.sqlite') 'production' $old
  $expired = New-Record 1 $older
  [IO.File]::Delete((Join-Path $expired.Feed 'RainfallStudioClient-0.12.0-preview1-full.nupkg'))
  (Get-Item -LiteralPath $expired.Feed).LastWriteTimeUtc = $older
  $current = New-Record 2 $older.AddHours(1)
  $badHash = New-Record 3 $older.AddHours(2)
  [IO.File]::WriteAllText($badHash.Installer, 'replacement of unverified origin')
  (Get-Item -LiteralPath $badHash.Installer).LastWriteTimeUtc = $older
  $unknownFeed = New-Record 4 $older.AddHours(3)
  $null = Write-FixtureFile (Join-Path $unknownFeed.Feed 'untracked.nupkg') 'untracked' $old
  (Get-Item -LiteralPath $unknownFeed.Feed).LastWriteTimeUtc = $old
  $deltaBase = New-Record 5 $older.AddHours(4)
  $oneLane = New-Record 6 $older.AddHours(5) 'main'
  $outOfScope = New-Record 7 $older.AddHours(6) 'local' (Join-Path $fixture 'external')
  $freshFile = New-Record 8 $old
  (Get-Item -LiteralPath $freshFile.Installer).LastWriteTimeUtc = $now
  $second = New-Record 9 $now.AddDays(-2)
  $newest = New-Record 10 $now.AddDays(-1)
  $expiredRun = New-BuildRun 'rsb-11111111' ([int]::MaxValue) 1
  $activeRun = New-BuildRun 'rsb-22222222' $PID (Get-Process -Id $PID).StartTime.ToUniversalTime().Ticks
  $dirtyRun = New-BuildRun 'rsb-44444444' ([int]::MaxValue) 1
  $checkout = Join-Path $dirtyRun 'src'
  $null = [IO.Directory]::CreateDirectory($checkout)
  & git.exe -C $checkout init --quiet
  Assert-That ($LASTEXITCODE -eq 0) 'Could not initialize the dirty checkout fixture.'
  $null = Write-FixtureFile (Join-Path $checkout 'uncommitted.txt') 'uncommitted source' $old
  $unmarkedRun = Split-Path -Parent (Write-FixtureFile (Join-Path $root 'runs/rsb-33333333/log.txt') 'unmarked' $old)
  $qa = Join-Path $root 'acceptance-synthetic'
  $null = Write-FixtureFile (Join-Path $qa 'candidate-data/library.sqlite') 'synthetic isolated DB' $old
  $null = New-RainfallQaArtifactMarker -BuildRoot $root -Directory $qa
  $qaUnknown = Split-Path -Parent (Write-FixtureFile (Join-Path $root 'old-manual-check/notes.txt') 'unknown' $old)
  $temp = Split-Path -Parent (Write-FixtureFile (Join-Path $browser 'temp/rainfall-fanqie-download-ABC123/download.wav') 'temporary' $old)
  (Get-Item -LiteralPath $temp).LastWriteTimeUtc = $old
  $electronTemp = Split-Path -Parent (Write-FixtureFile (Join-Path $browser 'temp/electron-download-ABC123/electron-v44.7.2-win32-x64.zip') 'temporary' $old)
  (Get-Item -LiteralPath $electronTemp).LastWriteTimeUtc = $old
  $protectedTemp = Split-Path -Parent (Write-FixtureFile (Join-Path $browser 'temp/playwright-artifacts-XYZ789/log.txt') 'protected' $old)
  (Get-Item -LiteralPath $protectedTemp).LastWriteTimeUtc = $old
  $lockPaths = @{ Paths = @((Join-Path $protectedTemp 'log.txt')); Commits = @($current.Commit); Processes = @() }
  $options = @{ SourceRoot = $source; ActiveDataRoot = $data; LauncherRoot = $launcher; Protection = $lockPaths; Now = $now }

  $report = Invoke-RainfallBuildCacheRetention @options
  $output = $report.buildOutputs
  Assert-That ($report.status -eq 'done' -and $report.errors -eq 0) "Sweep failed: $($report | ConvertTo-Json -Depth 5 -Compress)"
  Assert-That ($output.installersRemoved -eq 3 -and $output.updateFeedsRemoved -eq 3 -and $output.runsRemoved -eq 1) "Unexpected output totals: $output"
  foreach ($removed in @($expired.Archive, $expired.Installer, "$($expired.Installer).sha256", $expired.Feed, $expiredRun, $temp, $electronTemp)) {
    Assert-That (!(Test-Path -LiteralPath $removed)) "Expired artifact remains: $removed"
  }
  foreach ($kept in @($current.Installer, $current.Feed, $badHash.Installer, $unknownFeed.Feed, $deltaBase.Feed, $oneLane.Installer,
      $outOfScope.Installer, $freshFile.Installer, $second.Installer, $newest.Feed, $qa, $qaUnknown, $activeRun, $unmarkedRun, $protectedTemp, $data)) {
    Assert-That (Test-Path -LiteralPath $kept) "Protected artifact removed: $kept"
  }
  $options.Now = $now.AddDays(8)
  $again = Invoke-RainfallBuildCacheRetention @options
  Assert-That ($again.qaArtifacts.Removed -eq 1 -and !(Test-Path -LiteralPath $qa)) 'Expired marked QA directory was not removed by the shared sweep.'
  Assert-That (Test-Path -LiteralPath $qaUnknown) 'Unmarked acceptance directory was removed.'
  Assert-That (Test-Path -LiteralPath (Join-Path $checkout 'uncommitted.txt')) 'An expired build run with local edits was deleted.'
  Write-Output 'Seven-day shared retention fixture passed.'
} finally {
  if (Test-Path -LiteralPath $fixture) {
    $confirmed = Get-RainfallArtifactChild (Get-RainfallAbsolutePath $WorkspaceRoot) $fixture
    Remove-Item -LiteralPath $confirmed.FullName -Recurse -Force
  }
}
