#Requires -Version 7.0

function Get-RainfallBeijingRetentionDay([DateTimeOffset]$Now = [DateTimeOffset]::UtcNow) {
    $zone = [TimeZoneInfo]::FindSystemTimeZoneById('China Standard Time')
    [TimeZoneInfo]::ConvertTime($Now, $zone).ToString('yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture)
}

function New-RainfallBrowserSnapshotMarker {
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$Snapshot, [DateTimeOffset]$Now = [DateTimeOffset]::UtcNow)
    $folder = Get-Item -LiteralPath $Snapshot -Force -ErrorAction Stop
    if (!$folder.PSIsContainer -or ($folder.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        $folder.Name -notmatch '^source-[0-9a-f]{8}$' -or
        $folder.Parent.Name -notmatch '^win32-x64-24\.\d+\.\d+-[0-9a-f]{16}$') {
        throw 'Browser source snapshot has an invalid owner path.'
    }
    $marker = Join-Path $folder.FullName '.rainfall-source-owner.json'
    $body = [ordered]@{
        kind = 'rainfall-browser-source-snapshot'
        format = 1
        snapshotId = $folder.Name
        runtimeId = $folder.Parent.Name
        createdUtcTicks = $Now.UtcDateTime.Ticks
    } | ConvertTo-Json -Compress
    $bytes = [Text.Encoding]::UTF8.GetBytes($body)
    $file = [IO.File]::Open($marker, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
    try { $file.Write($bytes, 0, $bytes.Length); $file.Flush($true) }
    finally { $file.Dispose() }
}

function Test-RainfallBrowserSnapshotMarker([IO.DirectoryInfo]$Snapshot, [datetime]$Cutoff) {
    $marker = Join-Path $Snapshot.FullName '.rainfall-source-owner.json'
    try {
        $file = Get-Item -LiteralPath $marker -Force -ErrorAction Stop
        if ($file.PSIsContainer -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $file.Length -gt 512 -or
            $file.LastWriteTimeUtc -ge $Cutoff) { return $false }
        $owner = Get-Content -LiteralPath $marker -Raw -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
        if ($owner.kind -ne 'rainfall-browser-source-snapshot' -or $owner.format -ne 1 -or
            $owner.snapshotId -cne $Snapshot.Name -or $owner.runtimeId -cne $Snapshot.Parent.Name -or
            $owner.createdUtcTicks -isnot [long]) { return $false }
        $created = [DateTime]::new($owner.createdUtcTicks, [DateTimeKind]::Utc)
        return $created -lt $Cutoff -and
            [math]::Abs(($created - $Snapshot.CreationTimeUtc).TotalMinutes) -le 5
    } catch { return $false }
}

function Get-RainfallRetentionPath([string]$Path) {
    [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetFullPath($Path))
}

function Test-RainfallRetentionPhysicalPath([string]$Path) {
    for ($part = Get-RainfallRetentionPath $Path; $part; $part = Split-Path -Path $part -Parent) {
        $item = Get-Item -LiteralPath $part -Force -ErrorAction SilentlyContinue
        if ($item -and ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { return $false }
    }
    return $true
}

function Test-RainfallRetentionChild([string]$Root, [string]$Candidate) {
    $rootPath = Get-RainfallRetentionPath $Root
    $candidatePath = Get-RainfallRetentionPath $Candidate
    $candidatePath.StartsWith($rootPath + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)
}

function Test-RainfallRetentionContents([string]$Directory, [string]$AllowedJunction = '') {
    $pending = [Collections.Generic.Stack[IO.DirectoryInfo]]::new()
    $pending.Push((Get-Item -LiteralPath $Directory -Force))
    while ($pending.Count) {
        foreach ($item in $pending.Pop().EnumerateFileSystemInfos()) {
            if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
                if (!$AllowedJunction -or !(Get-RainfallRetentionPath $item.FullName).Equals((Get-RainfallRetentionPath $AllowedJunction), [StringComparison]::OrdinalIgnoreCase) -or
                    $item.LinkType -ne 'Junction') { return $false }
                continue
            }
            if ($item -is [IO.DirectoryInfo]) { $pending.Push($item) }
        }
    }
    return $true
}

function Get-RainfallRetentionProcessLines([string[]]$Provided) {
    if ($null -ne $Provided) { return @($Provided) }
    @(Get-CimInstance Win32_Process -ErrorAction Stop | ForEach-Object { @($_.CommandLine, $_.ExecutablePath) } | Where-Object { $_ })
}

function Test-RainfallRetentionActive([string]$Path, [string[]]$ProcessLines) {
    foreach ($line in $ProcessLines) {
        if ($line.Contains($Path, [StringComparison]::OrdinalIgnoreCase)) { return $true }
    }
    return $false
}

function Invoke-RainfallBrowserArtifactRetention {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$Workspace,
        [Parameter(Mandatory)][string]$CurrentSnapshot,
        [Parameter(Mandatory)][string]$BuildCacheRoot,
        [Parameter(Mandatory)][string]$CurrentBuildFingerprint,
        [DateTimeOffset]$Now = [DateTimeOffset]::UtcNow,
        [string[]]$ProcessCommandLines = $null
    )
    $report = [ordered]@{ snapshotsScanned = 0; snapshotsRemoved = 0; dependenciesRemoved = 0; tempRemoved = 0; buildCachesRemoved = 0; protected = 0; unsafe = 0; errors = 0 }
    $workspacePath = Get-RainfallRetentionPath $Workspace
    $runtime = Join-Path $workspacePath 'runtime'
    $temp = Join-Path $workspacePath 'temp'
    $cache = Get-RainfallRetentionPath $BuildCacheRoot
    $current = Get-RainfallRetentionPath $CurrentSnapshot
    $cutoff = $Now.UtcDateTime.AddDays(-7)
    if (!(Test-RainfallRetentionPhysicalPath $workspacePath) -or !(Test-RainfallRetentionPhysicalPath $runtime) -or
        !(Test-RainfallRetentionPhysicalPath $temp) -or !(Test-RainfallRetentionPhysicalPath $cache) -or
        !(Test-RainfallRetentionChild $runtime $current) -or $CurrentBuildFingerprint -notmatch '^[0-9a-f]{64}$') {
        $report.unsafe++; return [pscustomobject]$report
    }
    try { $processLines = Get-RainfallRetentionProcessLines $ProcessCommandLines }
    catch { $report.errors++; return [pscustomobject]$report }

    if (Test-Path -LiteralPath $runtime -PathType Container) {
        foreach ($version in Get-ChildItem -LiteralPath $runtime -Directory -Force) {
            if ($version.Name -notmatch '^win32-x64-24\.\d+\.\d+-[0-9a-f]{16}$' -or
                !(Test-RainfallRetentionPhysicalPath $version.FullName)) { $report.unsafe++; continue }
            foreach ($snapshot in Get-ChildItem -LiteralPath $version.FullName -Directory -Filter 'source-*' -Force) {
                $report.snapshotsScanned++
                if ($snapshot.Name -notmatch '^source-[0-9a-f]{8}$' -or
                    !(Test-RainfallRetentionChild $version.FullName $snapshot.FullName) -or
                    !(Test-RainfallRetentionPhysicalPath $snapshot.FullName)) { $report.unsafe++; continue }
                if ($snapshot.CreationTimeUtc -ge $cutoff) { continue }
                if ($snapshot.FullName.Equals($current, [StringComparison]::OrdinalIgnoreCase) -or
                    (Test-RainfallRetentionActive $snapshot.FullName $processLines)) { $report.protected++; continue }
                $names = @(Get-ChildItem -LiteralPath $snapshot.FullName -Force | ForEach-Object Name)
                $marked = '.rainfall-source-owner.json' -in $names
                if ($marked) { $owned = Test-RainfallBrowserSnapshotMarker $snapshot $cutoff }
                else {
                    $owned = ('src' -in $names) -and ('package.json' -in $names) -and
                        @($names | Where-Object { $_ -notin @('assets','build','scripts','src','templates','tools','package.json','package-lock.json','tsconfig.json') }).Count -eq 0
                }
                if (!$owned) {
                    $report.unsafe++; continue
                }
                $mediaJunction = Join-Path $snapshot.FullName 'tools/media'
                try {
                    if (!(Test-RainfallRetentionContents $snapshot.FullName $mediaJunction)) { $report.unsafe++; continue }
                    if (Test-Path -LiteralPath $mediaJunction) {
                        Remove-Item -LiteralPath $mediaJunction -Force -ErrorAction Stop
                    }
                    if (!(Test-RainfallRetentionContents $snapshot.FullName)) { $report.unsafe++; continue }
                    Remove-Item -LiteralPath $snapshot.FullName -Recurse -Force -ErrorAction Stop
                    $report.snapshotsRemoved++
                } catch { $report.errors++ }
            }
            if ($version.CreationTimeUtc -ge $cutoff -or
                $version.FullName.Equals((Split-Path -Path $current -Parent), [StringComparison]::OrdinalIgnoreCase) -or
                (Test-RainfallRetentionActive $version.FullName $processLines)) { continue }
            $versionNames = @(Get-ChildItem -LiteralPath $version.FullName -Force | ForEach-Object Name)
            $marker = Join-Path $version.FullName '.dependencies-ready'
            if (@($versionNames | Where-Object { $_ -notin @('node_modules','.dependencies-ready','.prepare.lock','package-lock.json','package.json') }).Count -gt 0 -or
                !(Test-Path -LiteralPath $marker -PathType Leaf) -or
                (Get-Content -LiteralPath $marker -Raw).Trim() -notmatch ('^' + [regex]::Escape(($version.Name -split '-')[-1]) + '[0-9a-f]{48}$')) {
                $report.protected++; continue
            }
            $lock = $null
            try {
                $lock = [IO.File]::Open((Join-Path $version.FullName '.prepare.lock'), 'Open', 'ReadWrite', 'None')
                if (!(Test-RainfallRetentionContents $version.FullName)) { $report.unsafe++; continue }
                $lock.Dispose(); $lock = $null
                Remove-Item -LiteralPath $version.FullName -Recurse -Force -ErrorAction Stop
                $report.dependenciesRemoved++
            } catch { $report.errors++ }
            finally { if ($lock) { $lock.Dispose() } }
        }
    }

    if (Test-Path -LiteralPath $temp -PathType Container) {
        foreach ($item in Get-ChildItem -LiteralPath $temp -Directory -Force) {
            if ($item.Name -notmatch '^(?:rainfall-(?:fanqie-download|fanqie-test|offline-acceptance|public-login)|playwright-artifacts|playwright_chromiumdev_profile)-[A-Za-z0-9]{6}$' -or
                $item.LastWriteTimeUtc -ge $cutoff) { continue }
            try {
                if (!(Test-RainfallRetentionPhysicalPath $item.FullName) -or
                    !(Test-RainfallRetentionContents $item.FullName)) { $report.unsafe++; continue }
                if (Test-RainfallRetentionActive $item.FullName $processLines) { $report.protected++; continue }
                $latest = @(Get-ChildItem -LiteralPath $item.FullName -Recurse -Force | Where-Object LastWriteTimeUtc -ge $cutoff | Select-Object -First 1)
                if ($latest.Count) { continue }
                Remove-Item -LiteralPath $item.FullName -Recurse -Force -ErrorAction Stop
                $report.tempRemoved++
            } catch { $report.errors++ }
        }
    }

    if (Test-Path -LiteralPath $cache -PathType Container) {
        foreach ($item in Get-ChildItem -LiteralPath $cache -Directory -Force) {
            if ($item.Name -notmatch '^[0-9a-f]{64}$' -or $item.Name -eq $CurrentBuildFingerprint -or
                $item.CreationTimeUtc -ge $cutoff) { continue }
            try {
                if (!(Test-RainfallRetentionPhysicalPath $item.FullName) -or
                    !(Test-RainfallRetentionContents $item.FullName)) { $report.unsafe++; continue }
                $names = @(Get-ChildItem -LiteralPath $item.FullName -Force | ForEach-Object Name)
                $marker = Join-Path $item.FullName '.build-ready'
                if (@($names | Where-Object { $_ -notin @('.build-ready','build') }).Count -gt 0 -or
                    !(Test-Path -LiteralPath $marker -PathType Leaf) -or
                    (Get-Content -LiteralPath $marker -Raw).Trim() -ne $item.Name -or
                    (Test-RainfallRetentionActive $item.FullName $processLines)) { $report.protected++; continue }
                Remove-Item -LiteralPath $item.FullName -Recurse -Force -ErrorAction Stop
                $report.buildCachesRemoved++
            } catch { $report.errors++ }
        }
    }
    [pscustomobject]$report
}
