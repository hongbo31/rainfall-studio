# Loaded after Build-OutputRetention.ps1. Caller owns the build lock.
# Update.exe uses its own fixture marker. Never promote the whole fixture to a QA
# artifact: it also contains the test profile, data, logs and acceptance evidence.
function Get-RainfallCompletedUpdateRelease([string]$BuildRoot, $InstalledRecord) {
  $records = Join-Path $BuildRoot 'records'
  Assert-RainfallPhysicalPath $records
  if (!(Test-Path -LiteralPath $records -PathType Container)) { return }
  foreach ($file in Get-ChildItem -LiteralPath $records -File -Filter 'rsb-*.json' | Sort-Object LastWriteTimeUtc -Descending) {
    try { $record = Get-RainfallRecordedOutputs $file $BuildRoot } catch { continue }
    if (!$record) { continue }
    if (!$record.Groups.feed -or !$record.Groups.archive -or !$record.Groups.installer -or
        $record.FeedVersion -cnotmatch '^(\d+\.\d+\.\d+)-preview\.(\d+)$') { continue }
    $series = $Matches[1]
    $number = [int]$Matches[2]
    $output = Split-Path -Parent (Split-Path -Parent $record.Feed)
    $release = Split-Path -Parent $output
    if ($InstalledRecord) {
      # Only Build-Latest -CleanupInstalled supplies the validated desktop build.
      if ($file.BaseName -cne $InstalledRecord.id -or $record.Commit -cne $InstalledRecord.sourceCommit) { continue }
      $completed = [datetime]::UtcNow
    } else {
      if ((Split-Path -Parent $release) -ne $BuildRoot -or
          (Split-Path -Leaf $release) -cnotmatch "^release-preview$number-[0-9-]+$") { continue }
      $receipt = Join-Path $release 'release-summary.json'
      if (!(Test-Path -LiteralPath $receipt -PathType Leaf)) { continue }
      $proof = Get-RainfallArtifactChild $release $receipt
      if ($proof.Length -gt 64KB) { continue }
      $summary = Get-Content -LiteralPath $receipt -Raw | ConvertFrom-Json
      if ($summary.commit -cne $record.Commit -or $summary.version -cne "v$($record.FeedVersion)" -or
          $summary.setupHashMatches -isnot [bool] -or !$summary.setupHashMatches -or $summary.verifiedAssets -lt 1 -or
          $summary.'native-auto.json' -isnot [bool] -or !$summary.'native-auto.json' -or
          $summary.'native-disabled.json' -isnot [bool] -or !$summary.'native-disabled.json' -or
          $summary.'public-delta/update-live-check.json' -isnot [bool] -or !$summary.'public-delta/update-live-check.json' -or
          $summary.'public-full/update-live-check.json' -isnot [bool] -or !$summary.'public-full/update-live-check.json') { continue }
      $completed = $proof.LastWriteTimeUtc
    }
    # Use the independent delivery files, never an installer or a feed inside a trial.
    foreach ($kind in 'archive','installer','feed') {
      if (!(Get-RainfallVerifiedOutputFiles $record $kind ([datetime]::MaxValue) $null)) { return }
    }
    return [pscustomobject]@{ Series = $series; Preview = $number; Completed = $completed }
  }
}

function Get-RainfallTrialApplication([IO.DirectoryInfo]$Directory, $Release, [datetime]$Cutoff, [switch]$Unpacked) {
  $manifest = Get-RainfallArtifactChild $Directory.FullName (Join-Path $Directory.FullName 'portable-manifest.json')
  if ($manifest.PSIsContainer -or $manifest.Length -gt 4MB) { throw 'Invalid trial manifest.' }
  $info = Get-Content -LiteralPath $manifest.FullName -Raw | ConvertFrom-Json
  if ($info.format -ne 1 -or $info.kind -cne 'windows-x64-portable' -or
      $info.credentialsIncluded -isnot [bool] -or $info.credentialsIncluded -or
      $info.loginIncluded -isnot [bool] -or $info.loginIncluded -or
      $info.sourceCommit -cnotmatch '^[0-9a-f]{40}$' -or $info.sourceCommitIsExact -ne $true -or
      $info.version -cnotmatch '^(\d+\.\d+\.\d+)-preview\.(\d+)$' -or
      $Matches[1] -ne $Release.Series -or [int]$Matches[2] -gt $Release.Preview -or
      (!$Unpacked -and $Directory.Name -cne ('app-' + $info.version.Replace('preview.', 'preview')))) { throw 'Unverified trial version.' }
  $paths = [Collections.Generic.HashSet[string]]::new([string[]]$info.files.path, [StringComparer]::OrdinalIgnoreCase)
  foreach ($name in 'RainfallStudio.exe','resources/app/build/main.cjs') {
    $entries = @($info.files.Where({ $_.path -ceq $name }))
    $path = Join-Path $Directory.FullName $name
    Assert-RainfallPhysicalPath $path
    if ($entries.Count -ne 1 -or $entries[0].sha256 -notmatch '^[0-9a-f]{64}$' -or
        (Get-FileHash -LiteralPath $path).Hash -ne $entries[0].sha256) {
      throw 'Trial executable hash mismatch.'
    }
  }
  $files = @(Get-RainfallArtifactFiles $Directory)
  foreach ($file in $files) {
    $relative = [IO.Path]::GetRelativePath($Directory.FullName, $file.FullName).Replace('\','/')
    if ($relative -match '(?i)(^|/)2026-10-15(/|$)' -or $file.LastWriteTimeUtc -gt $Cutoff -or $file.CreationTimeUtc -gt $Cutoff -or
        ($relative -cnotin @('portable-manifest.json','README.txt','Squirrel.exe','Squirrel-UpdateSelf.log','RainfallStudio_ExecutionStub.exe') -and
          !$paths.Contains($relative))) { throw "Unrecognized or recent application file: $relative" }
  }
  $files
}

function Test-RainfallTrialPackage([IO.FileInfo]$File, [string]$Version) {
  try { $zip = [IO.Compression.ZipFile]::OpenRead($File.FullName) }
  catch [IO.InvalidDataException] { return $false }
  try {
    $entry = $zip.GetEntry('RainfallStudioClient.nuspec')
    if (!$entry -or $entry.Length -gt 64KB) { return $false }
    $xml = [xml](Read-RainfallArchiveEntry $entry)
    $xml.package.metadata.id -ceq 'RainfallStudioClient' -and $xml.package.metadata.version -ceq $Version
  } finally { $zip.Dispose() }
}

function Invoke-RainfallUpdateTrialRetention {
  [CmdletBinding(SupportsShouldProcess)]
  param([Parameter(Mandatory)][string]$BuildRoot, [Parameter(Mandatory)]$Protection,
    [datetime]$Now = [datetime]::UtcNow, $CombinedMeasurement, $InstalledRecord)
  $root = Get-RainfallAbsolutePath $BuildRoot
  Assert-RainfallPhysicalPath $root
  if ($null -eq $Protection.Paths -or $null -eq $Protection.Processes) { throw 'Missing update trial protection.' }
  $report = [ordered]@{ scanned = 0; removed = 0; skipped = 0; errors = 0; retained = @(); payloads = @() }
  $measurement = New-RainfallRemovalMeasurement $root $CombinedMeasurement
  $trials = @(Get-ChildItem -LiteralPath $root -Force -Directory -Filter 'RainfallTrialQA-*')
  $cutoff = $Now.ToUniversalTime().AddHours(-1)
  $checkedRelease = $false
  foreach ($trial in $trials) {
    $report.scanned++
    try {
      $dir = Get-RainfallArtifactChild $root $trial.FullName
      if ($dir.Name -cnotmatch '^RainfallTrialQA-[0-9]{4,8}-(?:[a-z0-9]+-)*[a-f0-9]{5,8}$' -or
          (Test-RainfallArtifactProtected $dir.FullName $Protection)) { $report.skipped++; continue }
      if (!(Test-Path -LiteralPath (Join-Path $dir.FullName 'trial-qa.marker') -PathType Leaf)) { $report.skipped++; continue }
      $transition = $dir.Name.Split('-')[1]
      $destination = [int]$transition.Substring([int][math]::Floor($transition.Length / 2))
      $marker = Get-RainfallArtifactChild $dir.FullName (Join-Path $dir.FullName 'trial-qa.marker')
      if ($marker.PSIsContainer -or $marker.Length -gt 256) { $report.skipped++; continue }
      $label = [IO.File]::ReadAllText($marker.FullName).Trim()
      if ($label -cnotin @('Isolated Rainfall upgrade QA','isolated full update fixture','isolated updater test','auto','disabled') -and
          $label -cnotmatch '^(?:isolated|public) preview\.\d+ (?:to preview\.\d+ )?(?:full update test|update|(?:auto|disabled|public)(?: verification)?)$' -and
          $label -cnotmatch '^Isolated preview\.\d+ to preview\.\d+ Windows acceptance\.$') {
        $report.skipped++; continue
      }
      if ($marker.LastWriteTimeUtc -gt $cutoff -or $marker.CreationTimeUtc -gt $cutoff -or
          $dir.CreationTimeUtc -gt $cutoff -or $dir.LastWriteTimeUtc -gt $cutoff) { $report.skipped++; continue }
      $apps = @(Get-ChildItem -LiteralPath $dir.FullName -Directory -Force -Filter 'app-*')
      $packages = Join-Path $dir.FullName 'packages'
      $unpacked = Join-Path $dir.FullName 'squirrel-temp/tempb/lib/net45'
      $cache = $null
      if (Test-Path -LiteralPath $packages -PathType Container) { $cache = Get-RainfallArtifactChild $dir.FullName $packages }
      if (!$apps.Count -and !($cache -and $cache.GetFiles('*.nupkg').Count) -and
          !(Test-Path -LiteralPath $unpacked -PathType Container)) { $report.skipped++; continue }
      if (!$checkedRelease) {
        $release = Get-RainfallCompletedUpdateRelease $root $InstalledRecord
        $checkedRelease = $true
        if ($release -and $release.Completed -lt $cutoff) { $cutoff = $release.Completed }
        if (!$release) { $report.retained += 'Missing verified release or completed update acceptance.' }
      }
      # The source app of the next, still pending, upgrade may be the current version.
      if (!$release -or $destination -gt $release.Preview -or
          $dir.LastWriteTimeUtc -gt $cutoff -or $marker.LastWriteTimeUtc -gt $cutoff) {
        $report.skipped++; continue
      }
      $targets = [Collections.Generic.List[object]]::new()
      foreach ($app in $apps) {
        $item = Get-RainfallArtifactChild $dir.FullName $app.FullName
        $null = Get-RainfallQaArtifactTree $item -HistoricalPayload
        $files = @(Get-RainfallTrialApplication $item $release $cutoff)
        $targets.Add(@{ Directory = $item; Files = $files })
      }
      if ($cache) {
        foreach ($pkg in $cache.EnumerateFiles('*.nupkg')) {
          if ($pkg.Name -cnotmatch '^RainfallStudioClient-(\d+\.\d+\.\d+)-preview(\d+)(?:-full|-delta)?\.nupkg$' -or
              $Matches[1] -ne $release.Series -or [int]$Matches[2] -gt $release.Preview -or
              $pkg.LastWriteTimeUtc -gt $cutoff -or $pkg.CreationTimeUtc -gt $cutoff -or
              ($pkg.Attributes -band [IO.FileAttributes]::ReparsePoint)) { continue }
          if (!(Test-RainfallTrialPackage $pkg "$($Matches[1])-preview$($Matches[2])")) {
            $report.retained += $pkg.FullName
            continue
          }
          $targets.Add(@{ Directory = $null; Files = @($pkg) })
        }
      }
      if (Test-Path -LiteralPath $unpacked -PathType Container) {
        $item = Get-RainfallArtifactChild (Split-Path -Parent $unpacked) $unpacked
        $null = Get-RainfallQaArtifactTree $item -HistoricalPayload
        $files = @(Get-RainfallTrialApplication $item $release $cutoff -Unpacked)
        $targets.Add(@{ Directory = $item; Files = $files })
      }
      if (!$targets.Count) { $report.skipped++; continue }
      # A native acceptance run can start during the scan. Take a fresh snapshot
      # without losing the caller's extra protected paths.
      if (!$WhatIfPreference -and (Test-RainfallArtifactProtected $dir.FullName (Get-RainfallArtifactProtection))) {
        $report.skipped++; continue
      }
      foreach ($target in $targets) {
        $path = if ($target.Directory) { $target.Directory.FullName } else { $target.Files[0].FullName }
        $report.payloads += $path
        if (!$PSCmdlet.ShouldProcess($path,'Remove verified update test payload')) { continue }
        $files = @(Get-RainfallRemovalFiles $target.Files)
        if (Test-RainfallArtifactProtected $dir.FullName $Protection) { break }
        Assert-RainfallPhysicalPath $path
        try {
          if ($target.Directory) { Remove-RainfallArtifactTree $target.Directory $target.Files }
          else { Remove-RainfallArtifactFile $target.Files[0] }
        } catch {
          Add-RainfallRemovedFiles $measurement $files -CheckExists
          throw
        }
        Add-RainfallRemovedFiles $measurement $files
        $report.removed++
      }
    } catch { $report.errors++; $report.retained += "$($trial.Name) $($_.Exception.Message)" }
  }
  $report.space = Get-RainfallRemovalMeasurement $measurement
  [pscustomobject]$report
}
