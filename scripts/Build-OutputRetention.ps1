# Requires the build and QA artifact helpers, and the caller's exclusive build lock.

function Get-RainfallRecordedOutputs([IO.FileInfo]$File, [string]$BuildRoot) {
  if ($File.Name -cnotmatch '^rsb-[0-9a-f]{8}\.json$' -or $File.Length -gt 65536) { return }
  Assert-RainfallPhysicalPath $File.FullName
  $record = Get-Content -LiteralPath $File.FullName -Raw | ConvertFrom-Json
  if ($record.kind -cne 'rainfall-studio-verified-build' -or $record.id -cne $File.BaseName -or
      $record.lane -cnotin @('local', 'main') -or $record.sourceCommit -cnotmatch '^[0-9a-f]{40}$' -or
      $record.outputDirectory -isnot [string] -or ![IO.Path]::IsPathFullyQualified($record.outputDirectory)) { return }
  $output = Get-RainfallAbsolutePath $record.outputDirectory
  if (!(Test-RainfallRetentionChild $BuildRoot $output)) { return }
  Assert-RainfallPhysicalPath $output
  $suffix = [regex]::Escape($record.sourceCommit.Substring(0, 12))
  $name = "^RainfallStudio-[0-9][a-zA-Z0-9.-]*-$suffix-win-x64(?:-[0-9a-f]{8})?"
  $groups = @{ }
  if ($record.archiveName -cmatch "$name\.zip$" -and $record.sha256 -match '^[0-9a-f]{64}$') {
    $groups.archive = @{ (Join-Path $output $record.archiveName) = $record.sha256 }
  }
  if ($record.installerName -cmatch "$name-Setup\.exe$" -and $record.installerVerifiedFiles -gt 0 -and
      $record.installerSha256 -match '^[0-9a-f]{64}$') {
    $groups.installer = @{ (Join-Path $output $record.installerName) = $record.installerSha256 }
  }
  $feed = $null
  $feedVersion = $null
  $id = $File.BaseName.Substring(4)
  if ($groups.installer -and $record.updateFeedDirectory -cmatch "^update-feed/([0-9][a-zA-Z0-9.-]*)-$id$" -and
      $record.updatePackageName -cmatch '^RainfallStudioClient-[0-9][a-zA-Z0-9.-]*-full\.nupkg$' -and
      $record.updatePackageSha256 -match '^[0-9a-f]{64}$' -and $record.updateReleasesSha256 -match '^[0-9a-f]{64}$') {
    $feedVersion = $record.updateFeedDirectory.Substring('update-feed/'.Length) -replace "-$id$", ''
    $feed = Join-Path $output $record.updateFeedDirectory
    $members = @{
      (Join-Path $feed $record.updatePackageName) = $record.updatePackageSha256
      (Join-Path $feed 'RELEASES') = $record.updateReleasesSha256
    }
    if ($record.updateDeltaPackageName -or $record.updateDeltaIndexName) {
      if ($record.updateDeltaPackageName -cne $record.updatePackageName.Replace('-full.nupkg', '-delta.nupkg') -or
          $record.updateDeltaIndexName -cne 'rainfall-update-delta.json' -or $record.updateDeltaVerifiedFiles -le 0 -or
          $record.updateDeltaPackageSha256 -notmatch '^[0-9a-f]{64}$' -or $record.updateDeltaIndexSha256 -notmatch '^[0-9a-f]{64}$') { return }
      $members[(Join-Path $feed $record.updateDeltaPackageName)] = $record.updateDeltaPackageSha256
      $members[(Join-Path $feed $record.updateDeltaIndexName)] = $record.updateDeltaIndexSha256
    }
    $groups.feed = $members
  }
  [pscustomobject]@{ Stamp = $File.LastWriteTimeUtc; Lane = $record.lane; Commit = $record.sourceCommit;
    Groups = $groups; Feed = $feed; FeedVersion = $feedVersion; DeltaBase = $record.updateDeltaBaseVersion }
}

function Get-RainfallVerifiedOutputFiles($Record, [string]$Kind, [datetime]$Cutoff, $Protection, [switch]$AllowPartial) {
  $expected = $Record.Groups[$Kind]
  $directory = if ($Kind -eq 'feed') { $Record.Feed } else { Split-Path -Parent @($expected.Keys)[0] }
  Assert-RainfallPhysicalPath $directory
  if ($Kind -eq 'feed' -and $Protection -and (Test-RainfallArtifactProtected $directory $Protection)) { return }
  $files = [Collections.Generic.List[IO.FileInfo]]::new()
  foreach ($path in $expected.Keys) {
    if ($Protection -and (Test-RainfallArtifactProtected $path $Protection)) { return }
    $exists = Test-Path -LiteralPath $path -PathType Leaf
    if ($exists) {
      $file = Get-RainfallArtifactChild $directory $path
      if ($file.LastWriteTimeUtc -gt $Cutoff) { return }
      $files.Add($file)
    } elseif (!$AllowPartial -or (Test-Path -LiteralPath $path)) { return }
    $requiredSidecar = [IO.Path]::GetExtension($path) -in @('.zip', '.exe') -or
      [IO.Path]::GetFileName($path) -match '^(RELEASES|.+-full\.nupkg)$'
    if (($exists -and $requiredSidecar) -or (Test-Path -LiteralPath "$path.sha256")) {
      if (!(Test-Path -LiteralPath "$path.sha256" -PathType Leaf)) { return }
      $sidecar = Get-RainfallArtifactChild $directory "$path.sha256"
      if ($sidecar.Length -gt 1024 -or $sidecar.LastWriteTimeUtc -gt $Cutoff -or
          ($Protection -and (Test-RainfallArtifactProtected $sidecar.FullName $Protection)) -or
          (Get-RainfallArchiveSha $path) -ne $expected[$path]) { return }
      $files.Add($sidecar)
    }
  }
  if (!$files.Count) { return }
  if ($Kind -eq 'feed') {
    $folder = Get-RainfallArtifactChild (Split-Path -Parent $directory) $directory
    if ($folder.LastWriteTimeUtc -gt $Cutoff -or @(Get-ChildItem -LiteralPath $directory -Force).Count -ne $files.Count) { return }
  }
  foreach ($file in $files) {
    if ($expected.ContainsKey($file.FullName) -and
        (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash -ne $expected[$file.FullName]) { return }
  }
  $files.ToArray()
}

function Invoke-RainfallBuildOutputRetention([string]$BuildRoot, [datetime]$Cutoff, $Protection, $CombinedMeasurement) {
  $report = [ordered]@{ archivesRemoved = 0; installersRemoved = 0; updateFeedsRemoved = 0; runsRemoved = 0; bytesRemoved = 0L; errors = 0 }
  $measurement = New-RainfallRemovalMeasurement $BuildRoot $CombinedMeasurement
  $recordsRoot = Join-Path $BuildRoot 'records'
  if (Test-Path -LiteralPath $recordsRoot -PathType Container) {
    Assert-RainfallPhysicalPath $recordsRoot
    $records = @(foreach ($file in Get-ChildItem -LiteralPath $recordsRoot -File -Filter 'rsb-*.json' | Sort-Object LastWriteTimeUtc -Descending) {
      try { Get-RainfallRecordedOutputs $file $BuildRoot } catch { $report.errors++ }
    })
    $counts = @{ archive = 'archivesRemoved'; installer = 'installersRemoved'; feed = 'updateFeedsRemoved' }
    foreach ($kind in $counts.Keys) {
      $groups = @($records | Where-Object { $_.Groups[$kind] })
      $retainedPaths = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
      $retainedBases = @($groups | Where-Object { $_.Commit -in $Protection.Commits } | ForEach-Object DeltaBase)
      $lanes = @($groups | Group-Object Lane)
      foreach ($lane in $lanes) {
        $newest = @($lane.Group | Where-Object {
          $existing = @($_.Groups[$kind].Keys | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf })
          $existing.Count -eq $_.Groups[$kind].Count
        } | Select-Object -First 2)
        foreach ($record in $newest + @($lane.Group | Where-Object { $_.Commit -in $Protection.Commits -or $_.Stamp -gt $Cutoff })) {
          foreach ($path in $record.Groups[$kind].Keys) { [void]$retainedPaths.Add($path) }
          if ($record.DeltaBase) { $retainedBases += $record.DeltaBase }
        }
      }
      foreach ($lane in $lanes) {
        $replacement = $null
        $checkedReplacements = [Collections.Generic.HashSet[object]]::new()
        foreach ($record in $lane.Group) {
          if ($record.Stamp -gt $Cutoff -or @($record.Groups[$kind].Keys | Where-Object { $retainedPaths.Contains($_) }).Count -or
              !($record.Groups[$kind].Keys | Where-Object {
                (Test-Path -LiteralPath $_ -PathType Leaf) -or (Test-Path -LiteralPath "$_.sha256" -PathType Leaf)
              } | Select-Object -First 1) -or
              ($kind -eq 'feed' -and $record.FeedVersion -in $retainedBases)) { continue }
          try {
            if (!$replacement) {
              foreach ($newer in $lane.Group) {
                if ($newer.Stamp -le $record.Stamp) { break }
                if (!($newer.Groups[$kind].Keys | Where-Object { $retainedPaths.Contains($_) } | Select-Object -First 1) -or
                    !$checkedReplacements.Add($newer)) { continue }
                try {
                  if (@(Get-RainfallVerifiedOutputFiles $newer $kind ([datetime]::MaxValue) $null).Count) { $replacement = $newer; break }
                } catch { $report.errors++ }
              }
            }
            if (!$replacement) { continue }
            $files = @(Get-RainfallVerifiedOutputFiles $record $kind $Cutoff $Protection -AllowPartial)
            if (!$files.Count) { continue }
            # Remove only the verified files, and a feed directory only once it is empty.
            foreach ($file in $files) {
              $confirmed = Get-RainfallArtifactChild $file.DirectoryName $file.FullName
              $identity = Get-RainfallRemovalFiles @($confirmed)
              Remove-Item -LiteralPath $confirmed.FullName -Force -ErrorAction Stop
              Add-RainfallRemovedFiles $measurement @($identity)
            }
            if ($kind -eq 'feed' -and !(Get-ChildItem -LiteralPath $record.Feed -Force | Select-Object -First 1)) {
              $folder = Get-RainfallArtifactChild (Split-Path -Parent $record.Feed) $record.Feed
              [IO.Directory]::Delete($folder.FullName)
            }
            $report[$counts[$kind]]++
          } catch { $report.errors++ }
        }
      }
    }
  }
  $runs = Join-Path $BuildRoot 'runs'
  if (Test-Path -LiteralPath $runs -PathType Container) {
    Assert-RainfallPhysicalPath $runs
    foreach ($entry in Get-ChildItem -LiteralPath $runs -Directory -Filter 'rsb-*' -Force) {
      try {
        if ($entry.CreationTimeUtc -gt $Cutoff -or $entry.LastWriteTimeUtc -gt $Cutoff -or
            !(Read-RainfallRunOwner $runs $entry.FullName) -or (Test-RainfallArtifactProtected $entry.FullName $Protection)) { continue }
        $run = Get-RainfallArtifactChild $runs $entry.FullName
        $junctions = @(Get-RainfallBuildRunFixtureJunctions $run)
        $tree = Get-RainfallQaArtifactTree $run -KnownFixtureJunctions $junctions
        if ($tree.LatestWriteUtc -gt $Cutoff) { continue }
        $files = @(Get-RainfallRemovalFiles @(Get-RainfallArtifactFiles $run $junctions))
        try {
          if (Remove-RainfallBuildRun $runs $run.FullName $Protection) {
            $report.runsRemoved++
            Add-RainfallRemovedFiles $measurement $files
          }
        } catch {
          Add-RainfallRemovedFiles $measurement $files -CheckExists
          throw
        }
      } catch { $report.errors++ }
    }
  }
  $report.space = Get-RainfallRemovalMeasurement $measurement
  $report.bytesRemoved = $report.space.logicalBytesRemoved
  [pscustomobject]$report
}
