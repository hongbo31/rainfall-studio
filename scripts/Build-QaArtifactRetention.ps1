#Requires -Version 7.0
# This helper only owns explicitly marked, direct children of a developer build root.
. (Join-Path $PSScriptRoot 'Build-ArtifactRetention.ps1')

$script:RainfallQaMarkerName = '.rainfall-qa-artifact.json'
$script:RainfallQaRetention = [timespan]::FromDays(7)

function Test-RainfallQaReservedName([string]$Name) {
  $Name -match '^(?i:out|runs|records|cache|verification|browser-preview-builds|performance-fixtures|data|runtime|tools|temp|source|backup|backups|installed|install|packages)$' -or
    $Name -match '^(?i:release-|2026-10-15)'
}

function Get-RainfallQaChild([string]$BuildRoot, [string]$Directory) {
  $root = Get-RainfallAbsolutePath $BuildRoot
  $child = Get-RainfallAbsolutePath $Directory
  if (!(Test-Path -LiteralPath $root -PathType Container)) { throw "Build root does not exist: $root" }
  if ((Split-Path $child -Parent) -ne $root) { throw "QA artifact must be a direct build-root child: $child" }
  if (Test-RainfallQaReservedName (Split-Path $child -Leaf)) { throw "Reserved build directory cannot be QA owned: $child" }
  $item = Get-RainfallArtifactChild $root $child
  if (!$item.PSIsContainer) { throw "QA artifact is not a directory: $child" }
  $item
}

function Get-RainfallQaMarkerDigest([string]$Directory, [string]$Id, [string]$CreatedAtUtc, [int]$OwnerPid = 0) {
  $canonical = (Get-RainfallAbsolutePath $Directory).ToLowerInvariant()
  if ($OwnerPid -gt 0) {
    $text = "rainfall-studio-qa-artifact`n2`n$canonical`n$Id`n$CreatedAtUtc`n$OwnerPid"
  } else {
    $text = "rainfall-studio-qa-artifact`n1`n$canonical`n$Id`n$CreatedAtUtc"
  }
  [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($text))).ToLowerInvariant()
}

function New-RainfallQaArtifactMarker {
  [CmdletBinding()]
  param([Parameter(Mandatory)][string]$BuildRoot, [Parameter(Mandatory)][string]$Directory)
  $item = Get-RainfallQaChild $BuildRoot $Directory
  if ($item.CreationTimeUtc -lt [datetime]::UtcNow.AddHours(-1)) {
    throw "Only newly created QA directories may be marked: $($item.FullName)"
  }
  $markerPath = Join-Path $item.FullName $script:RainfallQaMarkerName
  if (Test-Path -LiteralPath $markerPath) { throw "QA marker already exists: $markerPath" }
  $id = [guid]::NewGuid().ToString('D')
  $createdAtUtc = [datetime]::UtcNow.ToString('o', [Globalization.CultureInfo]::InvariantCulture)
  $marker = [ordered]@{
    kind = 'rainfall-studio-qa-artifact'
    version = 1
    directory = $item.FullName
    id = $id
    createdAtUtc = $createdAtUtc
    sha256 = Get-RainfallQaMarkerDigest $item.FullName $id $createdAtUtc
  }
  $json = $marker | ConvertTo-Json -Depth 3
  $bytes = [Text.UTF8Encoding]::new($false).GetBytes($json + "`n")
  $stream = [IO.FileStream]::new($markerPath, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
  try { $stream.Write($bytes); $stream.Flush($true) }
  finally { $stream.Dispose() }
  $markerPath
}

function Read-RainfallQaArtifactMarker([IO.DirectoryInfo]$Directory) {
  $path = Join-Path $Directory.FullName $script:RainfallQaMarkerName
  if (!(Test-Path -LiteralPath $path -PathType Leaf)) { return $null }
  $item = Get-Item -LiteralPath $path -Force
  if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint -or $item.Length -gt 4096) { return $null }
  try { $marker = Get-Content -LiteralPath $path -Raw | ConvertFrom-Json -AsHashtable -ErrorAction Stop }
  catch { return $null }
  if ($marker.createdAtUtc -is [datetime]) {
    $marker.createdAtUtc = $marker.createdAtUtc.ToUniversalTime().ToString('o', [Globalization.CultureInfo]::InvariantCulture)
  }
  $ownerPid = 0
  if ($marker.version -eq 2) {
    if ($marker.Count -ne 7 -or $marker.ownerPid -isnot [ValueType] -or
        $marker.ownerPid -le 0 -or $marker.ownerPid -gt [int]::MaxValue) { return $null }
    $ownerPid = [int]$marker.ownerPid
  } elseif ($marker.version -ne 1 -or $marker.Count -ne 6) { return $null }
  if ($marker.kind -cne 'rainfall-studio-qa-artifact' -or
      $marker.directory -cne $Directory.FullName -or $marker.id -notmatch '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' -or
      $marker.createdAtUtc -notmatch '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{7}Z$' -or
      $marker.sha256 -cne (Get-RainfallQaMarkerDigest $Directory.FullName $marker.id $marker.createdAtUtc $ownerPid)) { return $null }
  try { $created = [datetime]::Parse($marker.createdAtUtc, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::AdjustToUniversal) }
  catch { return $null }
  [pscustomobject]@{ CreatedAtUtc = $created; Id = $marker.id; OwnerPid = $ownerPid }
}

function Get-RainfallQaArtifactTree([IO.DirectoryInfo]$Directory, [switch]$ProtectDeliverables) {
  $latest = $Directory.LastWriteTimeUtc
  $bytes = 0L
  $stack = [Collections.Generic.Stack[IO.DirectoryInfo]]::new()
  $stack.Push($Directory)
  while ($stack.Count -gt 0) {
    $parent = $stack.Pop()
    foreach ($item in $parent.EnumerateFileSystemInfos()) {
      if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "QA artifact contains a link: $($item.FullName)" }
      if ($item.Name -eq '.git') {
        $relative = [IO.Path]::GetRelativePath($Directory.FullName, $item.FullName).Replace('\', '/')
        if (!$ProtectDeliverables -or $item -isnot [IO.DirectoryInfo] -or
            $relative -cnotin @('src/.git', 'src-direct/.git')) {
          throw "Artifact contains a Git working directory or worktree pointer: $($item.FullName)"
        }
      }
      if ($item.LastWriteTimeUtc -gt $latest) { $latest = $item.LastWriteTimeUtc }
      if ($item -is [IO.DirectoryInfo]) { $stack.Push($item) }
      elseif ($item -is [IO.FileInfo]) {
        if ($ProtectDeliverables -and $item.Name -match '(?i)(?:-Setup\.exe$|\.nupkg$|^RELEASES$|^RainfallStudio-.*-win-x64(?:-[0-9a-f]{8})?\.zip$)') {
          throw "Build run may contain a deliverable: $($item.FullName)"
        }
        $bytes += $item.Length
      }
      else { throw "Unexpected QA artifact entry: $($item.FullName)" }
    }
  }
  [pscustomobject]@{ LatestWriteUtc = $latest; Bytes = $bytes }
}

function Invoke-RainfallQaArtifactRetention {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory)][string]$BuildRoot,
    [datetime]$Now = [datetime]::UtcNow,
    $Protection = $null,
    [switch]$DryRun
  )
  $root = Get-RainfallAbsolutePath $BuildRoot
  Assert-RainfallPhysicalPath $root
  if (!(Test-Path -LiteralPath $root -PathType Container)) { throw "Build root does not exist: $root" }
  if ($null -eq $Protection) { $Protection = Get-RainfallArtifactProtection }
  if ($null -eq $Protection.Paths -or $null -eq $Protection.Processes) { throw 'Incomplete artifact protection snapshot; no QA cleanup performed.' }
  $cutoff = $Now.ToUniversalTime() - $script:RainfallQaRetention
  $report = [ordered]@{ Scanned = 0; Eligible = 0; BytesEligible = 0L; Removed = 0; BytesRemoved = 0L;
    Skipped = 0; Errors = 0; EligiblePaths = [Collections.Generic.List[string]]::new() }
  $lease = $null
  if (!$DryRun) {
    $leasePath = Join-Path $root '.rainfall-qa-retention.lock'
    Assert-RainfallPhysicalPath $leasePath
    try { $lease = [IO.File]::Open($leasePath, 'OpenOrCreate', 'ReadWrite', 'None') }
    catch [IO.IOException] { $report.Skipped++; return [pscustomobject]$report }
  }
  try {
    $performanceRoot = Join-Path $root 'performance-fixtures'
    Assert-RainfallPhysicalPath $performanceRoot
    $entries = @(Get-ChildItem -LiteralPath $root -Directory -Force | Where-Object { !(Test-RainfallQaReservedName $_.Name) })
    if (Test-Path -LiteralPath $performanceRoot -PathType Container) {
      $entries += @(Get-ChildItem -LiteralPath $performanceRoot -Directory -Force |
        Where-Object Name -cmatch '^rainfall-(?:(?:core|renderer)-)?perf-fixture-[A-Za-z0-9]{6}$')
    }
    foreach ($entry in $entries) {
      $report.Scanned++
      try {
        $candidate = Get-RainfallQaChild $entry.Parent.FullName $entry.FullName
        $marker = Read-RainfallQaArtifactMarker $candidate
        if (!$marker -or $marker.CreatedAtUtc -gt $cutoff -or
            ($marker.OwnerPid -and (Get-Process -Id $marker.OwnerPid -ErrorAction SilentlyContinue)) -or
            (Test-RainfallArtifactProtected $candidate.FullName $Protection)) {
          $report.Skipped++; continue
        }
        $tree = Get-RainfallQaArtifactTree $candidate
        if ($tree.LatestWriteUtc -gt $cutoff) { $report.Skipped++; continue }
        $report.Eligible++
        $report.BytesEligible += $tree.Bytes
        $report.EligiblePaths.Add($candidate.FullName)
        if ($DryRun) { continue }
        # Re-evaluate both the directory and its contents immediately before removing it.
        $candidate = Get-RainfallQaChild $entry.Parent.FullName $candidate.FullName
        $current = Read-RainfallQaArtifactMarker $candidate
        if (!$current -or $current.CreatedAtUtc -ne $marker.CreatedAtUtc -or $current.Id -ne $marker.Id -or
            $current.OwnerPid -ne $marker.OwnerPid -or
            ($current.OwnerPid -and (Get-Process -Id $current.OwnerPid -ErrorAction SilentlyContinue)) -or
            (Test-RainfallArtifactProtected $candidate.FullName $Protection)) {
          $report.Skipped++; continue
        }
        $tree = Get-RainfallQaArtifactTree $candidate
        if ($tree.LatestWriteUtc -gt $cutoff) { $report.Skipped++; continue }
        Remove-Item -LiteralPath $candidate.FullName -Recurse -Force -ErrorAction Stop
        $report.Removed++
        $report.BytesRemoved += $tree.Bytes
      } catch { $report.Errors++ }
    }
  } finally { if ($lease) { $lease.Dispose() } }
  [pscustomobject]$report
}

# Only unrecorded scratch runs are eligible here, even with an accepted replacement. Build-Latest
# handles completed releases with its separate archive, installer, and desktop protection checks.
function Test-RainfallAbandonedBuildRun([string]$RecordsRoot, [IO.DirectoryInfo]$Run) {
  $record = Join-Path $RecordsRoot "$($Run.Name).json"
  Assert-RainfallPhysicalPath $record
  if (Test-Path -LiteralPath $record) { return $false }
  $archive = Join-Path $Run.FullName 'package.zip'
  Assert-RainfallPhysicalPath $archive
  if (!(Test-Path -LiteralPath $archive)) { return $true }
  if (!(Test-Path -LiteralPath $archive -PathType Leaf)) { return $false }
  try {
    $zip = [IO.Compression.ZipFile]::OpenRead($archive)
    $zip.Dispose()
    return $false
  } catch [IO.InvalidDataException] { return $true }
}
function Invoke-RainfallBuildRunRetention {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory)][string]$BuildRoot,
    [datetime]$Now = [datetime]::UtcNow,
    [string[]]$DirectoryName = @(),
    $Protection = $null,
    [switch]$DryRun
  )
  $report = [ordered]@{ Scanned = 0; Eligible = 0; BytesEligible = 0L; Removed = 0; BytesRemoved = 0L;
    Skipped = 0; Errors = 0; EligiblePaths = [Collections.Generic.List[string]]::new() }
  if (![IO.Path]::IsPathFullyQualified($BuildRoot) -or
      @($DirectoryName | Where-Object { $_ -cnotmatch '^rsb-[0-9a-f]{8}$' }).Count) {
    throw 'Build-run retention requires a full build-root path and exact build-run IDs.'
  }
  $root = Get-RainfallAbsolutePath $BuildRoot
  $runs = Join-Path $root 'runs'
  $records = Join-Path $root 'records'
  Assert-RainfallPhysicalPath $runs
  Assert-RainfallPhysicalPath $records
  if (!(Test-Path -LiteralPath $runs -PathType Container)) { return [pscustomobject]$report }
  $readProductionProtection = $null -eq $Protection
  if ($readProductionProtection) { $Protection = Get-RainfallArtifactProtection }
  if ($null -eq $Protection.Paths -or $null -eq $Protection.Processes) {
    throw 'Incomplete artifact protection snapshot; no build-run cleanup performed.'
  }
  $cutoff = $Now.ToUniversalTime() - $script:RainfallQaRetention
  $lease = $null
  if (!$DryRun) {
    $leasePath = Join-Path $runs '.rainfall-run-retention.lock'
    Assert-RainfallPhysicalPath $leasePath
    try { $lease = [IO.File]::Open($leasePath, 'OpenOrCreate', 'ReadWrite', 'None') }
    catch [IO.IOException] {
      $report.Skipped++
      return [pscustomobject]$report
    }
  }
  try {
    foreach ($entry in Get-ChildItem -LiteralPath $runs -Directory -Filter 'rsb-*' -Force -ErrorAction Stop) {
      if ($DirectoryName.Count -and $entry.Name -cnotin $DirectoryName) { continue }
      $report.Scanned++
      try {
        $candidate = Get-RainfallArtifactChild $runs $entry.FullName
        $marker = Join-Path $candidate.FullName 'rainfall-build-run.json'
        if (!(Test-Path -LiteralPath $marker -PathType Leaf) -or
            (Get-Item -LiteralPath $marker -Force -ErrorAction Stop).Length -gt 4096) { $report.Skipped++; continue }
        $owner = Read-RainfallRunOwner $runs $candidate.FullName
        if (!$owner -or $candidate.CreationTimeUtc -gt $cutoff -or
            (Test-RainfallArtifactProtected $candidate.FullName $Protection)) { $report.Skipped++; continue }
        $process = Get-Process -Id $owner.pid -ErrorAction SilentlyContinue
        if ($process -and (!$process.StartTime -or $process.StartTime.ToUniversalTime().Ticks -eq $owner.processStartTicks)) {
          $report.Skipped++
          continue
        }
        if (!(Test-RainfallAbandonedBuildRun $records $candidate)) { $report.Skipped++; continue }
        $tree = Get-RainfallQaArtifactTree $candidate -ProtectDeliverables
        if ($tree.LatestWriteUtc -gt $cutoff) { $report.Skipped++; continue }
        $report.Eligible++
        $report.BytesEligible += $tree.Bytes
        $report.EligiblePaths.Add($candidate.FullName)
        if ($DryRun) { continue }

        $candidate = Get-RainfallArtifactChild $runs $candidate.FullName
        $currentOwner = Read-RainfallRunOwner $runs $candidate.FullName
        if (!$currentOwner -or $currentOwner.pid -ne $owner.pid -or
            $currentOwner.processStartTicks -ne $owner.processStartTicks) { $report.Skipped++; continue }
        if ($readProductionProtection) { $Protection = Get-RainfallArtifactProtection }
        if (!(Test-RainfallAbandonedBuildRun $records $candidate)) { $report.Skipped++; continue }
        $tree = Get-RainfallQaArtifactTree $candidate -ProtectDeliverables
        $process = Get-Process -Id $currentOwner.pid -ErrorAction SilentlyContinue
        if ($tree.LatestWriteUtc -gt $cutoff -or (Test-RainfallArtifactProtected $candidate.FullName $Protection) -or
            ($process -and (!$process.StartTime -or $process.StartTime.ToUniversalTime().Ticks -eq $currentOwner.processStartTicks))) {
          $report.Skipped++; continue
        }
        $candidate = Get-RainfallArtifactChild $runs $candidate.FullName
        Remove-Item -LiteralPath $candidate.FullName -Recurse -Force -ErrorAction Stop
        $report.Removed++
        $report.BytesRemoved += $tree.Bytes
      } catch { $report.Errors++ }
    }
  } finally {
    if ($lease) { $lease.Dispose() }
  }
  [pscustomobject]$report
}
