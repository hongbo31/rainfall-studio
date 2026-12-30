function Get-RainfallAbsolutePath([string]$Path) {
  [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetFullPath($Path))
}

function New-RainfallRemovalMeasurement([string]$VolumePath, $CombinedMeasurement) {
  if ($IsWindows -and !('Rainfall.RetentionFileInfo' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

namespace Rainfall {
    public static class RetentionFileInfo {
        [StructLayout(LayoutKind.Sequential)]
        private struct FileIdInfo {
            public ulong VolumeSerial, Low, High;
        }

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool GetFileInformationByHandleEx(
            SafeFileHandle file, int infoClass, out FileIdInfo result, uint length);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern bool GetDiskFreeSpaceEx(
            string directory, out ulong available, out ulong total, out ulong free);

        public static string Identity(string path) {
            using var file = File.OpenHandle(path, FileMode.Open, FileAccess.Read,
                FileShare.ReadWrite | FileShare.Delete);
            if (!GetFileInformationByHandleEx(file, 18, out var info, 24))
                return null;
            return $"{info.VolumeSerial:x16}:{info.High:x16}{info.Low:x16}";
        }

        public static long? FreeBytes(string path) {
            return GetDiskFreeSpaceEx(path, out _, out _, out var free) ? (long)free : null;
        }
    }
}
'@
  }
  $before = if ($IsWindows) { [Rainfall.RetentionFileInfo]::FreeBytes($VolumePath + [IO.Path]::DirectorySeparatorChar) }
  @{
    Path = $VolumePath; Before = $before; Logical = 0L; Unique = 0L; Unknown = 0; Combined = $CombinedMeasurement
    Ids = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
  }
}

function Get-RainfallRemovalFiles([IO.FileInfo[]]$Files) {
  foreach ($file in $Files) {
    $id = if ($IsWindows) {
      try { [Rainfall.RetentionFileInfo]::Identity($file.FullName) } catch { $null }
    }
    [pscustomobject]@{ Path = $file.FullName; Bytes = $file.Length; Identity = $id }
  }
}

function Add-RainfallRemovedFiles($Measurement, $Files, [switch]$CheckExists) {
  foreach ($file in $Files) {
    if ($CheckExists -and (Test-Path -LiteralPath $file.Path)) { continue }
    for ($scope = $Measurement; $null -ne $scope; $scope = $scope.Combined) {
      $scope.Logical += $file.Bytes
      if (!$file.Identity) { $scope.Unknown++ }
      elseif ($scope.Ids.Add($file.Identity)) { $scope.Unique += $file.Bytes }
    }
  }
}

function Get-RainfallRemovalMeasurement($Measurement) {
  $after = if ($IsWindows) { [Rainfall.RetentionFileInfo]::FreeBytes($Measurement.Path + [IO.Path]::DirectorySeparatorChar) }
  [pscustomobject]@{
    logicalBytesRemoved = $Measurement.Logical
    uniqueFileBytesRemoved = if (!$Measurement.Unknown) { $Measurement.Unique }
    filesWithoutIdentity = $Measurement.Unknown
    diskFreeBeforeBytes = $Measurement.Before
    diskFreeAfterBytes = $after
    diskFreeDeltaBytes = if ($null -ne $Measurement.Before -and $null -ne $after) { $after - $Measurement.Before }
  }
}

function Assert-RainfallPhysicalPath([string]$Path) {
  for ($part = Get-RainfallAbsolutePath $Path; $part; $part = Split-Path -Path $part -Parent) {
    $item = Get-Item -LiteralPath $part -Force -ErrorAction SilentlyContinue
    if ($item -and ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
      throw "构建路径含链接或重解析点：$part"
    }
  }
}

function Get-RainfallArtifactChild([string]$Root, [string]$Path) {
  $rootPath = Get-RainfallAbsolutePath $Root
  $target = Get-RainfallAbsolutePath $Path
  if ((Split-Path -Path $target -Parent) -ne $rootPath) {
    throw "产物不在指定管理目录内：$target"
  }
  Assert-RainfallPhysicalPath $target
  Get-Item -LiteralPath $target -Force
}

function Test-RainfallPathOverlap([string]$First, [string]$Second) {
  $a = Get-RainfallAbsolutePath $First
  $b = Get-RainfallAbsolutePath $Second
  $a -eq $b -or
    $a.StartsWith($b.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase) -or
    $b.StartsWith($a.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase)
}

function Get-RainfallArtifactProtection([string]$LauncherRoot = (Join-Path $env:LOCALAPPDATA 'RainfallStudioLauncher')) {
  $paths = [Collections.Generic.List[string]]::new()
  $commits = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
  $processes = Get-CimInstance -ClassName Win32_Process -ErrorAction Stop |
    Select-Object ProcessId, ExecutablePath, CommandLine
  $pointer = Join-Path $LauncherRoot 'verified-desktop.json'
  $references = @()
  if (Test-Path -LiteralPath $pointer) {
    $current = Get-Content -LiteralPath $pointer -Raw | ConvertFrom-Json
    if ($current.validation -ne 'accepted' -or !$current.packageRoot -or !$current.dataRoot) {
      throw '无法识别当前桌面交付记录，跳过历史清理。'
    }
    $references += $current
    if ($current.backupRoot) {
      foreach ($name in @('previous-pointer.json', 'verified-desktop.json')) {
        $file = Join-Path $current.backupRoot $name
        if (Test-Path -LiteralPath $file -PathType Leaf) {
          $references += Get-Content -LiteralPath $file -Raw | ConvertFrom-Json
        }
      }
    }
  }
  $legacy = Join-Path $LauncherRoot 'current.json'
  if (Test-Path -LiteralPath $legacy -PathType Leaf) {
    $delivery = Get-Content -LiteralPath $legacy -Raw | ConvertFrom-Json
    $references += @($delivery.current, $delivery.previous) | Where-Object { $_ }
  }
  $previous = Join-Path $LauncherRoot 'previous-desktop.json'
  if (Test-Path -LiteralPath $previous -PathType Leaf) {
    $references += Get-Content -LiteralPath $previous -Raw | ConvertFrom-Json
  }
  foreach ($name in @('last-verified-launch.json', 'last-launch.json')) {
    $file = Join-Path $LauncherRoot $name
    if (!(Test-Path -LiteralPath $file -PathType Leaf)) { continue }
    $launch = Get-Content -LiteralPath $file -Raw | ConvertFrom-Json
    if ($processes | Where-Object {
      $_.ProcessId -eq $launch.pid -and (!$_.ExecutablePath -or $_.ExecutablePath -eq $launch.exe)
    }) { $references += $launch }
  }
  foreach ($reference in $references) {
    foreach ($value in @($reference.packageRoot, $reference.executable, $reference.exe, $reference.dataRoot,
        $reference.browserDataRoot, $reference.backupRoot, $reference.backupPath)) {
      if (!$value) { continue }
      if (![IO.Path]::IsPathFullyQualified($value)) { throw '交付记录中存在无法确认的路径。' }
      $paths.Add((Get-RainfallAbsolutePath $value))
    }
    if ($reference.sourceCommit -match '^[0-9a-f]{40}$') { [void]$commits.Add($reference.sourceCommit) }
  }
  $desktops = @([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('CommonDesktopDirectory')) |
    Where-Object { $_ -and (Test-Path -LiteralPath $_ -PathType Container) } | Select-Object -Unique
  $shortcuts = @(foreach ($desktop in $desktops) { Get-ChildItem -LiteralPath $desktop -File -Filter 'Rainfall*.lnk' })
  if ($shortcuts.Count) {
    $shell = New-Object -ComObject WScript.Shell
    foreach ($shortcut in $shortcuts) {
      $link = $shell.CreateShortcut($shortcut.FullName)
      if ([IO.Path]::IsPathFullyQualified($link.TargetPath)) { $paths.Add((Split-Path -Parent $link.TargetPath)) }
      if ([IO.Path]::IsPathFullyQualified($link.WorkingDirectory)) {
        $directory = Get-RainfallAbsolutePath $link.WorkingDirectory
        $paths.Add($directory)
        $installedManifest = Join-Path $directory 'portable-manifest.json'
        if (Test-Path -LiteralPath $installedManifest -PathType Leaf) {
          $manifestFile = Get-RainfallArtifactChild $directory $installedManifest
          if ($manifestFile.Length -le 4MB) {
            $manifest = Get-Content -LiteralPath $manifestFile.FullName -Raw | ConvertFrom-Json
            if ($manifest.sourceCommit -match '^[0-9a-f]{40}$') { [void]$commits.Add($manifest.sourceCommit) }
          }
        }
      }
    }
  }
  [pscustomobject]@{ Paths = $paths; Commits = $commits; Processes = @($processes) }
}

function Test-RainfallArtifactProtected([string]$Path, $Protection) {
  if ($Path -match '(?i)(^|[\\/])2026-10-15([\\/]|$)') { return $true }
  foreach ($protected in $Protection.Paths) {
    if (Test-RainfallPathOverlap $Path $protected) { return $true }
  }
  foreach ($process in $Protection.Processes) {
    if (($process.ExecutablePath -and [IO.Path]::IsPathFullyQualified($process.ExecutablePath) -and
        (Test-RainfallPathOverlap $Path $process.ExecutablePath)) -or
        ($process.CommandLine -and $process.CommandLine.Contains($Path, [StringComparison]::OrdinalIgnoreCase))) {
      return $true
    }
  }
  $false
}

function Get-RainfallArtifactFiles([IO.DirectoryInfo]$Directory, [string[]]$KnownFixtureJunctions = @()) {
  $pending = [Collections.Generic.Stack[IO.DirectoryInfo]]::new()
  $pending.Push($Directory)
  while ($pending.Count) {
    foreach ($item in $pending.Pop().EnumerateFileSystemInfos()) {
      if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
        if ($item.FullName -in $KnownFixtureJunctions -and $item.LinkType -eq 'Junction') { continue }
        throw "产物内含链接，保留该目录：$($Directory.FullName)"
      }
      if ($item -is [IO.DirectoryInfo]) { $pending.Push($item) } else { $item }
    }
  }
}

function Remove-RainfallArtifactFile([IO.FileInfo]$File) {
  $current = [IO.FileInfo]::new($File.FullName)
  if (!$current.Exists -or ($current.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
      $current.Length -ne $File.Length -or $current.LastWriteTimeUtc -ne $File.LastWriteTimeUtc) {
    throw "清理前文件已变化：$($File.FullName)"
  }
  if ($current.IsReadOnly) { $current.IsReadOnly = $false }
  [IO.File]::Delete($current.FullName)
}

function Remove-RainfallArtifactTree([IO.DirectoryInfo]$Directory, [IO.FileInfo[]]$Files, [IO.FileInfo]$OwnerMarker) {
  $root = Get-RainfallArtifactChild (Split-Path -Parent $Directory.FullName) $Directory.FullName
  $prefix = $root.FullName + [IO.Path]::DirectorySeparatorChar
  $folders = @(Get-ChildItem -LiteralPath $root.FullName -Directory -Recurse -Force)
  if (($folders | Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint } | Select-Object -First 1) -or
      ($Files | Where-Object { !$_.FullName.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase) } | Select-Object -First 1)) {
    throw "清理前目录范围已变化：$($root.FullName)"
  }
  foreach ($group in $Files | Group-Object DirectoryName) {
    Assert-RainfallPhysicalPath $group.Name
    foreach ($file in $group.Group) {
      if ($OwnerMarker -and $file.FullName -eq $OwnerMarker.FullName) { continue }
      Remove-RainfallArtifactFile $file
    }
  }
  foreach ($folder in $folders | Sort-Object { $_.FullName.Length } -Descending) {
    $entry = Get-RainfallArtifactChild (Split-Path -Parent $folder.FullName) $folder.FullName
    [IO.Directory]::Delete($entry.FullName)
  }
  $root = Get-RainfallArtifactChild (Split-Path -Parent $root.FullName) $root.FullName
  if ($OwnerMarker) {
    Assert-RainfallPhysicalPath $root.FullName
    Remove-RainfallArtifactFile $OwnerMarker
  }
  [IO.Directory]::Delete($root.FullName)
}

function Get-RainfallBuildRunFixtureJunctions([IO.DirectoryInfo]$Run) {
  foreach ($sourceName in @('src', 'src-direct')) {
    $qaRoot = Join-Path $Run.FullName "$sourceName-build"
    if (!(Test-Path -LiteralPath $qaRoot -PathType Container)) { continue }
    Assert-RainfallPhysicalPath $qaRoot
    $expected = Join-Path $Run.FullName "$sourceName/node_modules"
    Assert-RainfallPhysicalPath $expected
    foreach ($fixture in Get-ChildItem -LiteralPath $qaRoot -Directory -Filter 'membership-ui-*' -Force) {
      if ($fixture.Name -cnotmatch '^membership-ui-[0-9A-Za-z]{6}$') { continue }
      $app = Join-Path $fixture.FullName 'app'
      $modulePath = Join-Path $app 'node_modules'
      $link = Get-Item -LiteralPath $modulePath -Force -ErrorAction SilentlyContinue
      if (!$link -or $link.LinkType -ne 'Junction' -or ![IO.Path]::IsPathFullyQualified($link.Target) -or
          (Get-RainfallAbsolutePath $link.Target) -ne $expected) { continue }
      Assert-RainfallPhysicalPath $app
      $manifestPath = Join-Path $app 'package.json'
      if (!(Test-Path -LiteralPath $manifestPath -PathType Leaf) -or
          !(Test-Path -LiteralPath (Join-Path $app 'test-host.cjs') -PathType Leaf)) { continue }
      $manifest = Get-RainfallArtifactChild $app $manifestPath
      if ($manifest.Length -gt 4096) { continue }
      $entry = Get-Content -LiteralPath $manifest.FullName -Raw | ConvertFrom-Json
      if ($entry.name -ceq 'rainfall-membership-test' -and $entry.version -ceq '0.0.0' -and $entry.main -ceq 'test-host.cjs') {
        $link.FullName
      }
    }
  }
}

function Read-RainfallRunOwner([string]$RunsRoot, [string]$Path) {
  $directory = Get-RainfallArtifactChild $RunsRoot $Path
  if (!$directory.PSIsContainer -or $directory.Name -notmatch '^rsb-[0-9a-f]{8}$') { return }
  $marker = Join-Path $directory.FullName 'rainfall-build-run.json'
  if (!(Test-Path -LiteralPath $marker -PathType Leaf)) { return }
  $null = Get-RainfallArtifactChild $directory.FullName $marker
  $owner = Get-Content -LiteralPath $marker -Raw | ConvertFrom-Json
  if ($owner.kind -eq 'rainfall-studio-build-run' -and $owner.id -eq $directory.Name -and
      $owner.pid -gt 0 -and $owner.processStartTicks -gt 0) { $owner }
}

function Remove-RainfallBuildRun([string]$RunsRoot, [string]$Path, $Protection, [switch]$CurrentRun) {
  $owner = Read-RainfallRunOwner $RunsRoot $Path
  if (!$owner -or (Test-RainfallArtifactProtected $Path $Protection)) { return $false }
  $process = Get-Process -Id $owner.pid -ErrorAction SilentlyContinue
  if ($CurrentRun) {
    if ($owner.pid -ne $PID -or $process.StartTime.ToUniversalTime().Ticks -ne $owner.processStartTicks) { return $false }
  } elseif ($process -and (!$process.StartTime -or $process.StartTime.ToUniversalTime().Ticks -eq $owner.processStartTicks)) {
    return $false
  }
  $directory = Get-RainfallArtifactChild $RunsRoot $Path
  $fixtureJunctions = @(Get-RainfallBuildRunFixtureJunctions $directory)
  $files = @(Get-RainfallArtifactFiles $directory $fixtureJunctions)
  if (!$CurrentRun) {
    foreach ($child in $directory.EnumerateDirectories()) {
      $gitDirectory = Join-Path $child.FullName '.git'
      if (!(Test-Path -LiteralPath $gitDirectory)) { continue }
      # A linked worktree or edits in an old build checkout need explicit review.
      if (!(Test-Path -LiteralPath $gitDirectory -PathType Container)) { return $false }
      $git = Get-Command git.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
      if (!$git) { return $false }
      $changed = & $git.Source --no-optional-locks -C $child.FullName status --porcelain --untracked-files=normal 2>$null
      if ($LASTEXITCODE -ne 0 -or $changed) { return $false }
    }
  }
  $directory = Get-RainfallArtifactChild $RunsRoot $directory.FullName
  if ($fixtureJunctions.Count) {
    $confirmed = @(Get-RainfallBuildRunFixtureJunctions $directory)
    if ($confirmed.Count -ne $fixtureJunctions.Count -or @($fixtureJunctions | Where-Object { $_ -notin $confirmed }).Count) { return $false }
    foreach ($junction in $confirmed) { [IO.Directory]::Delete($junction) }
    $files = @(Get-RainfallArtifactFiles $directory)
  }
  # Keep ownership evidence until every payload and subdirectory is gone. If a
  # tool is still locked Windows can leave a partial run for the next idle pass.
  $marker = Get-RainfallArtifactChild $directory.FullName (Join-Path $directory.FullName 'rainfall-build-run.json')
  if (!$marker.PSIsContainer -and $marker.FullName -in $files.FullName) {
    Remove-RainfallArtifactTree $directory $files -OwnerMarker $marker
  } else { return $false }
  $true
}

function Get-RainfallArchiveSha([string]$Archive) {
  $sidecar = "$Archive.sha256"
  if (!(Test-Path -LiteralPath $sidecar -PathType Leaf)) { return }
  $null = Get-RainfallArtifactChild (Split-Path -Path $Archive -Parent) $sidecar
  $text = (Get-Content -LiteralPath $sidecar -Raw).TrimEnd()
  $filename = [regex]::Escape((Split-Path -Path $Archive -Leaf))
  if ($text -match "^([0-9a-fA-F]{64})  $filename$") { $Matches[1].ToLowerInvariant() }
}

function Read-RainfallArchiveEntry($Entry) {
  $reader = [IO.StreamReader]::new($Entry.Open())
  try { $reader.ReadToEnd() } finally { $reader.Dispose() }
}

function Assert-RainfallPortableArchive([string]$Archive, [string]$Commit) {
  $zip = [IO.Compression.ZipFile]::OpenRead($Archive)
  try {
    $files = [Collections.Generic.Dictionary[string,IO.Compression.ZipArchiveEntry]]::new([StringComparer]::OrdinalIgnoreCase)
    foreach ($entry in $zip.Entries) {
      $name = $entry.FullName.Replace('\', '/').TrimEnd('/')
      if (!$name -or $name -match '(^|/)\.{1,2}(/|$)|^/|[:\x00-\x1f]|//') {
        throw "压缩包路径无效：$name"
      }
      if ($entry.Name) { $files.Add($name, $entry) }
    }
    $manifest = Read-RainfallArchiveEntry $files['portable-manifest.json'] | ConvertFrom-Json
    if ($manifest.format -ne 1 -or $manifest.kind -ne 'windows-x64-portable' -or
        !$manifest.sourceCommitIsExact -or $manifest.sourceCommit -ne $Commit -or
        $files.Count -ne @($manifest.files).Count + 2) { throw '压缩包清单与构建结果不符。' }
    $listed = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    foreach ($file in $manifest.files) {
      if (!$listed.Add($file.path) -or $file.sha256 -notmatch '^[0-9a-f]{64}$' -or
          !$files.ContainsKey($file.path)) { throw "压缩包缺少清单文件或存在重复项：$($file.path)" }
      $stream = $files[$file.path].Open()
      try {
        if ((Get-FileHash -InputStream $stream -Algorithm SHA256).Hash -ne $file.sha256) {
          throw "压缩包文件校验失败：$($file.path)"
        }
      } finally { $stream.Dispose() }
    }
    foreach ($required in @('RainfallStudio.exe', 'resources/app/package.json', 'resources/app/build/core.cjs',
        'resources/app/build/ui/index.html', 'resources/app/tools/media/ffmpeg.exe', 'resources/app/tools/media/ffprobe.exe')) {
      if (!$listed.Contains($required)) { throw "压缩包缺少必要文件：$required" }
    }
    if (!$files.ContainsKey('README.txt')) { throw '压缩包缺少使用说明。' }
    $manifest
  } finally { $zip.Dispose() }
}

function Test-RainfallCacheHasData([string]$Root, $Files) {
  foreach ($file in $Files) {
    $relative = [IO.Path]::GetRelativePath($Root, $file.FullName)
    if ($relative -match '(?i)(^|[\\/])(?:backups?|browser-sessions|candidate-data|credentials|production|2026-10-15)([\\/]|$)|\.sqlite3?(?:[-.]\S+)?$') { return $true }
  }
  $false
}

function Remove-RainfallBuildCaches([string]$CacheRoot, [string]$OutputDirectory, $Protection, [datetime]$Cutoff = [datetime]::MaxValue) {
  Assert-RainfallPhysicalPath $CacheRoot
  $downloads = Join-Path $CacheRoot 'downloads'
  Assert-RainfallPhysicalPath $downloads
  $entries = @(
    if (Test-Path -LiteralPath $downloads -PathType Container) {
      Get-ChildItem -LiteralPath $downloads -File -Force |
        Where-Object Name -Match '^(?:(?:node-v\d+\.\d+\.\d+-win-x64|electron-v\d+\.\d+\.\d+-win32-x64|ffmpeg-\d+(\.\d+)+-essentials_build|PowerShell-\d+\.\d+\.\d+-win-x64|chrome-win64)\.zip|7z\d+-x64\.exe)(?:\.partial-[0-9a-f]{8}|\.curl|\.sample|\.fresh)?$' |
        ForEach-Object FullName
    }
    Join-Path $CacheRoot 'npm/_cacache'
    Join-Path $CacheRoot 'npm/_logs'
    Join-Path $CacheRoot 'npm/_update-notifier-last-checked'
    Join-Path $CacheRoot 'electron'
  )
  $bytes = 0L
  foreach ($entry in $entries) {
    try {
      if (!(Test-Path -LiteralPath $entry) -or
          (Test-RainfallPathOverlap $entry $OutputDirectory) -or
          (Test-RainfallArtifactProtected $entry $Protection)) { continue }
      $item = Get-RainfallArtifactChild (Split-Path -Parent $entry) $entry
      if ($item.PSIsContainer) {
        $files = @(Get-RainfallArtifactFiles $item)
        if ($Cutoff -ne [datetime]::MaxValue -and ($item.CreationTimeUtc -gt $Cutoff -or $item.LastWriteTimeUtc -gt $Cutoff -or
            ($files | Where-Object { $_.CreationTimeUtc -gt $Cutoff -or $_.LastWriteTimeUtc -gt $Cutoff } | Select-Object -First 1))) { continue }
        if (Test-RainfallCacheHasData $item.FullName $files) { continue }
        $size = ($files | Measure-Object -Property Length -Sum).Sum
        Remove-RainfallArtifactTree $item $files
      } else {
        if ($item.CreationTimeUtc -gt $Cutoff -or $item.LastWriteTimeUtc -gt $Cutoff) { continue }
        $size = $item.Length
        Remove-RainfallArtifactFile $item
      }
      $bytes += [long]$size
    } catch { Write-Warning "保留无法安全清理的构建缓存 $entry。$($_.Exception.Message)" }
  }
  $bytes
}

function Remove-RainfallSupersededBuilds([string]$RecordsRoot, [string]$RunsRoot, $Verified, $Protection, [string]$CacheRoot) {
  if ($Verified.id -notmatch '^rsb-[0-9a-f]{8}$' -or
      $Verified.archiveName -notmatch '^RainfallStudio-[0-9A-Za-z.-]+-win-x64(?:-[0-9a-f]{8})?\.zip$') {
    throw '新包没有有效的交付记录。'
  }
  $receiptPath = Join-Path $RecordsRoot "$($Verified.id).json"
  $null = Get-RainfallArtifactChild $RecordsRoot $receiptPath
  $receipt = Get-Content -LiteralPath $receiptPath -Raw | ConvertFrom-Json
  $currentArchive = Join-Path $Verified.outputDirectory $Verified.archiveName
  $null = Get-RainfallArtifactChild $Verified.outputDirectory $currentArchive
  if ($receipt.kind -ne 'rainfall-studio-verified-build' -or $receipt.id -ne $Verified.id -or
      $receipt.archiveName -ne $Verified.archiveName -or $receipt.sourceCommit -ne $Verified.sourceCommit -or
      $receipt.outputDirectory -ne $Verified.outputDirectory -or $receipt.lane -ne $Verified.lane -or
      $receipt.sha256 -ne $Verified.sha256 -or (Get-RainfallArchiveSha $currentArchive) -ne $Verified.sha256 -or
      (Get-FileHash -LiteralPath $currentArchive -Algorithm SHA256).Hash -ne $Verified.sha256) {
    throw '新包校验记录不完整，保留现有历史产物。'
  }
  $archives = 0
  $runs = 0
  $keptCommits = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
  [void]$keptCommits.Add($Verified.sourceCommit)
  $records = Get-ChildItem -LiteralPath $RecordsRoot -File -Filter 'rsb-*.json' |
    Sort-Object LastWriteTimeUtc -Descending
  foreach ($record in $records) {
    try {
      $record = Get-RainfallArtifactChild $RecordsRoot $record.FullName
      $old = Get-Content -LiteralPath $record.FullName -Raw | ConvertFrom-Json
      if ($old.kind -ne 'rainfall-studio-verified-build' -or $record.BaseName -ne $old.id -or
          $old.id -notmatch '^rsb-[0-9a-f]{8}$' -or $old.id -eq $Verified.id -or
          $old.lane -ne $Verified.lane -or $old.outputDirectory -ne $Verified.outputDirectory -or
          $old.sourceCommit -notmatch '^[0-9a-f]{40}$' -or $old.sha256 -notmatch '^[0-9a-f]{64}$' -or
          $old.archiveName -notmatch '^RainfallStudio-[0-9A-Za-z.-]+-win-x64(?:-[0-9a-f]{8})?\.zip$' -or
          $old.archiveName -eq $Verified.archiveName) { continue }
      $archive = Join-Path $Verified.outputDirectory $old.archiveName
      if (!(Test-Path -LiteralPath $archive -PathType Leaf)) { continue }
      $item = Get-RainfallArtifactChild $Verified.outputDirectory $archive
      if ((Test-RainfallArtifactProtected $item.FullName $Protection) -or
          (Test-RainfallArtifactProtected "$($item.FullName).sha256" $Protection)) { continue }
      if ((Get-RainfallArchiveSha $item.FullName) -ne $old.sha256 -or
          (Get-FileHash -LiteralPath $item.FullName -Algorithm SHA256).Hash -ne $old.sha256) { continue }
      if ($Protection.Commits.Contains($old.sourceCommit) -and $keptCommits.Add($old.sourceCommit)) { continue }
      Remove-Item -LiteralPath $item.FullName -Force
      Remove-Item -LiteralPath "$($item.FullName).sha256" -Force
      Remove-Item -LiteralPath $record.FullName -Force
      $archives++
    } catch { Write-Warning "保留无法安全清理的构建记录 $($record.Name)。$($_.Exception.Message)" }
  }
  foreach ($run in Get-ChildItem -LiteralPath $RunsRoot -Directory -Filter 'rsb-*') {
    if ($run.Name -eq $Verified.id) { continue }
    try { if (Remove-RainfallBuildRun $RunsRoot $run.FullName $Protection) { $runs++ } }
    catch { Write-Warning "保留无法安全清理的验证目录 $($run.Name)。$($_.Exception.Message)" }
  }
  $cacheBytes = if ($CacheRoot) { Remove-RainfallBuildCaches $CacheRoot $Verified.outputDirectory $Protection } else { 0L }
  [pscustomobject]@{ Archives = $archives; Runs = $runs; CacheBytes = $cacheBytes }
}
