#Requires -Version 7.0
# This helper owns marked QA directories in the build root and individually registered historical payloads.
. (Join-Path $PSScriptRoot 'Build-ArtifactRetention.ps1')

$script:RainfallQaMarkerName = '.rainfall-qa-artifact.json'
$script:RainfallQaRetention = [timespan]::FromDays(7)

function Test-RainfallQaReservedName([string]$Name) {
  $Name -match '^(?i:out|runs|records|cache|verification|browser-preview-builds|performance-fixtures|data|runtime|tools|temp|source|backup|backups|installed|install|packages)$' -or
    $Name -match '^(?i:release-|RainfallTrialQA-|2026-10-15)'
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

function Get-RainfallQaMarkerDigest([string]$Directory, [string]$Id, [string]$CreatedAtUtc) {
  $canonical = (Get-RainfallAbsolutePath $Directory).ToLowerInvariant()
  $text = "rainfall-studio-qa-artifact`n1`n$canonical`n$Id`n$CreatedAtUtc"
  [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($text))).ToLowerInvariant()
}

function New-RainfallQaArtifactMarker {
  [CmdletBinding()]
  param([Parameter(Mandatory)][string]$BuildRoot, [Parameter(Mandatory)][string]$Directory)
  $item = Get-RainfallQaChild $BuildRoot $Directory
  if ($item.CreationTimeUtc -lt [datetime]::UtcNow.AddHours(-1)) {
    throw "Only newly created QA directories may be marked: $($item.FullName)"
  }
  Write-RainfallQaArtifactMarker $item
}

function Write-RainfallQaArtifactMarker([IO.DirectoryInfo]$Item) {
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

function Resolve-RainfallHistoricalQaPath([string]$BuildRoot, [string]$RelativePath) {
  if ($RelativePath -notmatch '^[^\\/:]+(?:[\\/][^\\/:]+)*$' -or
      $RelativePath -match '(^|[\\/])(?:\.{1,2}|2026-10-15)([\\/]|$)') { throw 'Invalid relative historical QA path.' }
  $root = Get-RainfallAbsolutePath $BuildRoot
  $path = Get-RainfallAbsolutePath ([IO.Path]::GetFullPath($RelativePath, $root))
  if (!$path.StartsWith($root + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
    throw 'Historical QA path is outside the build root.'
  }
  Assert-RainfallPhysicalPath $path
  $path
}

function Get-RainfallHistoricalQaEvidence([string]$BuildRoot, $Entry) {
  if ($Entry.path -isnot [string] -or $Entry.evidence -isnot [string] -or $Entry.sha256 -cnotmatch '^[a-f0-9]{64}$') { return }
  $parts = $Entry.path -split '[\\/]'
  $proofParts = $Entry.evidence -split '[\\/]'
  if ($parts.Count -lt 2 -or $parts[0] -ne $proofParts[0] -or
      ((Test-RainfallQaReservedName $parts[0]) -and $parts[0] -ne 'verification')) { return }
  $path = Resolve-RainfallHistoricalQaPath $BuildRoot $Entry.path
  $evidence = Resolve-RainfallHistoricalQaPath $BuildRoot $Entry.evidence
  if ((Test-RainfallPathOverlap $path $evidence) -or !(Test-Path -LiteralPath $evidence -PathType Leaf)) { return }
  if ((Get-FileHash -LiteralPath $evidence -Algorithm SHA256).Hash -ine $Entry.sha256) { return }
  $path
}

function Get-RainfallHistoricalQaChild([string]$Path) {
  $item = Get-RainfallArtifactChild (Split-Path -Parent $Path) $Path
  if (!$item.PSIsContainer) { throw 'Historical QA payload is not a directory.' }
  $item
}

function Read-RainfallHistoricalQaIndex([string]$BuildRoot) {
  $path = Join-Path $BuildRoot 'records/qa-history-retention.json'
  Assert-RainfallPhysicalPath $path
  if (!(Test-Path -LiteralPath $path -PathType Leaf)) { return }
  if ((Get-Item -LiteralPath $path).Length -gt 1MB) { throw 'Historical QA index is too large.' }
  $index = Get-Content -LiteralPath $path -Raw | ConvertFrom-Json
  if ($index.kind -ne 'rainfall-studio-historical-qa' -or $index.version -ne 1 -or $index.entries -isnot [array]) {
    throw 'Invalid historical QA index.'
  }
  $index.entries
}

function Register-RainfallHistoricalQaArtifact {
  [CmdletBinding()]
  param([Parameter(Mandatory)][string]$BuildRoot, [Parameter(Mandatory)][string]$RelativePath,
    [Parameter(Mandatory)][string]$Evidence, [Parameter(Mandatory)][string]$EvidenceSha256,
    [Parameter(Mandatory)]$Protection)
  # Caller holds the build lock and has independently audited the proof and the selected tree.
  $root = Get-RainfallAbsolutePath $BuildRoot
  $entry = [pscustomobject]@{ path = $RelativePath; evidence = $Evidence; sha256 = $EvidenceSha256 }
  $path = Get-RainfallHistoricalQaEvidence $root $entry
  if (!$path -or (Test-RainfallArtifactProtected $path $Protection)) { throw 'Historical QA evidence or protection check failed.' }
  $item = Get-RainfallHistoricalQaChild $path
  $tree = Get-RainfallQaArtifactTree $item -HistoricalPayload
  $index = @(Read-RainfallHistoricalQaIndex $root)
  foreach ($existing in $index) {
    $other = Resolve-RainfallHistoricalQaPath $root $existing.path
    if ($other -eq $path -and $existing.evidence -eq $Evidence -and $existing.sha256 -eq $EvidenceSha256 -and
        (Read-RainfallQaArtifactMarker $item)) { return $tree }
    if (Test-RainfallPathOverlap $other $path) { throw 'Overlapping historical QA entries.' }
  }
  $recordsRoot = Join-Path $root 'records'
  Assert-RainfallPhysicalPath $recordsRoot
  [void][IO.Directory]::CreateDirectory($recordsRoot)
  $destination = Join-Path $recordsRoot 'qa-history-retention.json'
  $staging = "$destination.$([guid]::NewGuid().ToString('N')).tmp"
  try {
    $json = @{ kind = 'rainfall-studio-historical-qa'; version = 1; entries = @($index) + @($entry) } | ConvertTo-Json -Depth 5
    [IO.File]::WriteAllText($staging, $json)
    $marker = if (!(Read-RainfallQaArtifactMarker $item)) { Write-RainfallQaArtifactMarker $item }
    try { [IO.File]::Move($staging, $destination, $true) }
    catch { if ($marker) { [IO.File]::Delete($marker) }; throw }
  } finally { [IO.File]::Delete($staging) }
  $tree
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
  if ($marker.Count -ne 6 -or $marker.kind -cne 'rainfall-studio-qa-artifact' -or $marker.version -ne 1 -or
      $marker.directory -cne $Directory.FullName -or $marker.id -notmatch '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' -or
      $marker.createdAtUtc -notmatch '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{7}Z$' -or
      $marker.sha256 -cne (Get-RainfallQaMarkerDigest $Directory.FullName $marker.id $marker.createdAtUtc)) { return $null }
  try { $created = [datetime]::Parse($marker.createdAtUtc, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::AdjustToUniversal) }
  catch { return $null }
  [pscustomobject]@{ CreatedAtUtc = $created }
}

function Get-RainfallQaArtifactTree([IO.DirectoryInfo]$Directory, [switch]$HistoricalPayload, [string[]]$KnownFixtureJunctions = @(), [switch]$MeasureHistoricalContents) {
  $latest = if ($MeasureHistoricalContents) { $Directory.CreationTimeUtc } else { $Directory.LastWriteTimeUtc }
  $bytes = 0L
  $stack = [Collections.Generic.Stack[IO.DirectoryInfo]]::new()
  $stack.Push($Directory)
  while ($stack.Count -gt 0) {
    $parent = $stack.Pop()
    foreach ($item in $parent.EnumerateFileSystemInfos()) {
      if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
        if ($item.FullName -in $KnownFixtureJunctions -and $item.LinkType -eq 'Junction') { continue }
        throw "QA artifact contains a link: $($item.FullName)"
      }
      if ($HistoricalPayload -and ($item.Name -match '^(?i:\.git|credentials|browser-sessions|user-data|User Data|Local Storage|Session Storage|IndexedDB)$' -or
          ($item -is [IO.FileInfo] -and $item.Name -match '^(?i:Cookies(?:-journal)?|Login Data.*|Web Data.*|Local State|.*\.(?:sqlite3?|db)(?:[-.].*)?)$'))) {
        throw "Historical QA payload contains workspace or account state: $($item.FullName)"
      }
      if ($MeasureHistoricalContents -and $parent.FullName -eq $Directory.FullName -and
          $item.Name -ceq $script:RainfallQaMarkerName -and $item -is [IO.FileInfo]) { continue }
      if ($item.LastWriteTimeUtc -gt $latest) { $latest = $item.LastWriteTimeUtc }
      if ($item -is [IO.DirectoryInfo]) { $stack.Push($item) }
      elseif ($item -is [IO.FileInfo]) { $bytes += $item.Length }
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
    [ValidateNotNullOrEmpty()][string[]]$ReviewedHistoricalPaths,
    $CombinedMeasurement
  )
  $root = Get-RainfallAbsolutePath $BuildRoot
  Assert-RainfallPhysicalPath $root
  if (!(Test-Path -LiteralPath $root -PathType Container)) { throw "Build root does not exist: $root" }
  if ($null -eq $Protection) { $Protection = Get-RainfallArtifactProtection }
  if ($null -eq $Protection.Paths -or $null -eq $Protection.Processes) { throw 'Incomplete artifact protection snapshot; no QA cleanup performed.' }
  $cutoff = $Now.ToUniversalTime() - $script:RainfallQaRetention
  $report = [ordered]@{ Scanned = 0; Eligible = 0; Removed = 0; BytesRemoved = 0L; Skipped = 0; Errors = 0 }
  $measurement = New-RainfallRemovalMeasurement $root $CombinedMeasurement
  $folders = @(Get-ChildItem -LiteralPath $root -Directory -Force)
  $historical = @{}
  try {
    foreach ($entry in Read-RainfallHistoricalQaIndex $root) {
      $path = Resolve-RainfallHistoricalQaPath $root $entry.path
      $historical[$path] = $entry
      if (Test-Path -LiteralPath $path -PathType Container) { $folders += Get-Item -LiteralPath $path -Force }
    }
  } catch { $report.Errors++ }
  $performance = Join-Path $root 'performance-fixtures'
  if (Test-Path -LiteralPath $performance -PathType Container) {
    try {
      $null = Get-RainfallArtifactChild $root $performance
      $folders += @(Get-ChildItem -LiteralPath $performance -Directory -Force)
    } catch { $report.Errors++ }
  }
  $useReviewedAge = $PSBoundParameters.ContainsKey('ReviewedHistoricalPaths')
  if ($useReviewedAge) {
    # The caller holds the build lock and has reviewed the exact historical payloads.
    $folders = @(foreach ($relative in $ReviewedHistoricalPaths) {
      $path = Resolve-RainfallHistoricalQaPath $root $relative
      if (!$historical.ContainsKey($path) -or !(Get-RainfallHistoricalQaEvidence $root $historical[$path])) {
        throw "Reviewed historical payload lacks verified registration: $relative"
      }
      Get-RainfallHistoricalQaChild $path
    })
  }
  foreach ($entry in $folders | Sort-Object FullName -Unique) {
    $historicalEntry = $historical[$entry.FullName]
    if (!$historicalEntry -and (Test-RainfallQaReservedName $entry.Name)) { continue }
    $report.Scanned++
    try {
      $candidate = if ($historicalEntry) { Get-RainfallHistoricalQaChild $entry.FullName }
        else { Get-RainfallQaChild $entry.Parent.FullName $entry.FullName }
      $marker = Read-RainfallQaArtifactMarker $candidate
      if (!$marker -or (!$useReviewedAge -and $marker.CreatedAtUtc -gt $cutoff) -or
          (Test-RainfallArtifactProtected $candidate.FullName $Protection)) {
        $report.Skipped++; continue
      }
      if ($historicalEntry -and !(Get-RainfallHistoricalQaEvidence $root $historicalEntry)) { $report.Skipped++; continue }
      $tree = Get-RainfallQaArtifactTree $candidate -HistoricalPayload:([bool]$historicalEntry) -MeasureHistoricalContents:$useReviewedAge
      if ($tree.LatestWriteUtc -gt $cutoff) { $report.Skipped++; continue }
      $report.Eligible++
      # Re-evaluate both the directory and its contents immediately before removing it.
      $candidate = if ($historicalEntry) { Get-RainfallHistoricalQaChild $candidate.FullName }
        else { Get-RainfallQaChild $entry.Parent.FullName $candidate.FullName }
      if (!(Read-RainfallQaArtifactMarker $candidate) -or (Test-RainfallArtifactProtected $candidate.FullName $Protection)) {
        $report.Skipped++; continue
      }
      if ($historicalEntry -and !(Get-RainfallHistoricalQaEvidence $root $historicalEntry)) { $report.Skipped++; continue }
      $tree = Get-RainfallQaArtifactTree $candidate -HistoricalPayload:([bool]$historicalEntry) -MeasureHistoricalContents:$useReviewedAge
      if ($tree.LatestWriteUtc -gt $cutoff) { $report.Skipped++; continue }
      $files = @(Get-RainfallRemovalFiles @(Get-RainfallArtifactFiles $candidate))
      try { Remove-Item -LiteralPath $candidate.FullName -Recurse -Force -ErrorAction Stop }
      catch {
        Add-RainfallRemovedFiles $measurement $files -CheckExists
        throw
      }
      Add-RainfallRemovedFiles $measurement $files
      $report.Removed++
    } catch { $report.Errors++ }
  }
  $report.space = Get-RainfallRemovalMeasurement $measurement
  $report.BytesRemoved = $report.space.logicalBytesRemoved
  [pscustomobject]$report
}
