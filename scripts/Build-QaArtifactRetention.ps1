#Requires -Version 7.0
# This helper only owns explicitly marked, direct children of a developer build root.
. (Join-Path $PSScriptRoot 'Build-ArtifactRetention.ps1')

$script:RainfallQaMarkerName = '.rainfall-qa-artifact.json'
$script:RainfallQaRetention = [timespan]::FromDays(7)

function Test-RainfallQaReservedName([string]$Name) {
  $Name -match '^(?i:out|runs|records|cache|verification|browser-preview-builds|data|runtime|tools|temp|source|backup|backups|installed|install|packages)$' -or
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
  if ($marker.Count -ne 6 -or $marker.kind -cne 'rainfall-studio-qa-artifact' -or $marker.version -ne 1 -or
      $marker.directory -cne $Directory.FullName -or $marker.id -notmatch '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' -or
      $marker.createdAtUtc -notmatch '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{7}Z$' -or
      $marker.sha256 -cne (Get-RainfallQaMarkerDigest $Directory.FullName $marker.id $marker.createdAtUtc)) { return $null }
  try { $created = [datetime]::Parse($marker.createdAtUtc, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::AdjustToUniversal) }
  catch { return $null }
  [pscustomobject]@{ CreatedAtUtc = $created }
}

function Get-RainfallQaArtifactTree([IO.DirectoryInfo]$Directory) {
  $latest = $Directory.LastWriteTimeUtc
  $bytes = 0L
  $stack = [Collections.Generic.Stack[IO.DirectoryInfo]]::new()
  $stack.Push($Directory)
  while ($stack.Count -gt 0) {
    $parent = $stack.Pop()
    foreach ($item in $parent.EnumerateFileSystemInfos()) {
      if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "QA artifact contains a link: $($item.FullName)" }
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
    $Protection = $null
  )
  $root = Get-RainfallAbsolutePath $BuildRoot
  Assert-RainfallPhysicalPath $root
  if (!(Test-Path -LiteralPath $root -PathType Container)) { throw "Build root does not exist: $root" }
  if ($null -eq $Protection) { $Protection = Get-RainfallArtifactProtection }
  if ($null -eq $Protection.Paths -or $null -eq $Protection.Processes) { throw 'Incomplete artifact protection snapshot; no QA cleanup performed.' }
  $cutoff = $Now.ToUniversalTime() - $script:RainfallQaRetention
  $report = [ordered]@{ Scanned = 0; Eligible = 0; Removed = 0; BytesRemoved = 0L; Skipped = 0; Errors = 0 }
  foreach ($entry in Get-ChildItem -LiteralPath $root -Directory -Force) {
    if (Test-RainfallQaReservedName $entry.Name) { continue }
    $report.Scanned++
    try {
      $candidate = Get-RainfallQaChild $root $entry.FullName
      $marker = Read-RainfallQaArtifactMarker $candidate
      if (!$marker -or $marker.CreatedAtUtc -gt $cutoff -or (Test-RainfallArtifactProtected $candidate.FullName $Protection)) {
        $report.Skipped++; continue
      }
      $tree = Get-RainfallQaArtifactTree $candidate
      if ($tree.LatestWriteUtc -gt $cutoff) { $report.Skipped++; continue }
      $report.Eligible++
      # Re-evaluate both the directory and its contents immediately before removing it.
      $candidate = Get-RainfallQaChild $root $candidate.FullName
      if (!(Read-RainfallQaArtifactMarker $candidate) -or (Test-RainfallArtifactProtected $candidate.FullName $Protection)) {
        $report.Skipped++; continue
      }
      $tree = Get-RainfallQaArtifactTree $candidate
      if ($tree.LatestWriteUtc -gt $cutoff) { $report.Skipped++; continue }
      Remove-Item -LiteralPath $candidate.FullName -Recurse -Force -ErrorAction Stop
      $report.Removed++
      $report.BytesRemoved += $tree.Bytes
    } catch { $report.Errors++ }
  }
  [pscustomobject]$report
}
