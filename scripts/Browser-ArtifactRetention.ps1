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

function Test-RainfallRetentionContents([string]$Directory, [string]$AllowedJunction = '', [datetime]$Cutoff = [datetime]::MaxValue) {
    $pending = [Collections.Generic.Stack[IO.DirectoryInfo]]::new()
    $pending.Push((Get-Item -LiteralPath $Directory -Force))
    while ($pending.Count) {
        foreach ($item in $pending.Pop().EnumerateFileSystemInfos()) {
            if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
                if (!$AllowedJunction -or !(Get-RainfallRetentionPath $item.FullName).Equals((Get-RainfallRetentionPath $AllowedJunction), [StringComparison]::OrdinalIgnoreCase) -or
                    $item.LinkType -ne 'Junction') { return $false }
                continue
            }
            if ($item.LastWriteTimeUtc -gt $Cutoff) { return $false }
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
        if ($line.Replace('/', '\').Contains($Path, [StringComparison]::OrdinalIgnoreCase)) { return $true }
    }
    return $false
}

function Test-RainfallBrowserRetentionProtected([string]$Path, [string[]]$ProcessLines, [string[]]$ProtectedPaths) {
    if ($Path -match '(?i)(^|[\\/])2026-10-15([\\/]|$)' -or (Test-RainfallRetentionActive $Path $ProcessLines)) { return $true }
    foreach ($protectedPath in $ProtectedPaths) {
        if ($Path -eq $protectedPath -or (Test-RainfallRetentionChild $protectedPath $Path) -or
            (Test-RainfallRetentionChild $Path $protectedPath)) { return $true }
    }
    return $false
}

function Open-RainfallBrowserRuntimeLock([string]$Workspace, [int]$WaitSeconds = 0) {
    $lockPath = Join-Path $Workspace '.runtime-retention.lock'
    if (!(Test-RainfallRetentionPhysicalPath $lockPath)) { throw 'Browser runtime retention lock path contains a link.' }
    $deadline = [datetime]::UtcNow.AddSeconds($WaitSeconds)
    while ($true) {
        try { return [IO.File]::Open($lockPath, 'OpenOrCreate', 'ReadWrite', 'None') }
        catch [IO.IOException] {
            if (($_.Exception.HResult -band 0xffff) -notin @(32, 33) -or [datetime]::UtcNow -ge $deadline) { throw }
            Start-Sleep -Milliseconds 200
        }
    }
}

function Invoke-RainfallBrowserArtifactRetention {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$Workspace,
        [string]$CurrentSnapshot,
        [string]$CurrentLockHash,
        [DateTimeOffset]$Now = [DateTimeOffset]::UtcNow,
        [string[]]$ProcessCommandLines = $null,
        [string[]]$ProtectedPaths = @()
    )
    $report = [ordered]@{ snapshotsScanned = 0; snapshotsRemoved = 0; dependenciesRemoved = 0; detachedDependenciesRemoved = 0; tempRemoved = 0; protected = 0; unsafe = 0; errors = 0 }
    $workspacePath = Get-RainfallRetentionPath $Workspace
    $runtime = Join-Path $workspacePath 'runtime'
    $temp = Join-Path $workspacePath 'temp'
    $current = if ($CurrentSnapshot) { Get-RainfallRetentionPath $CurrentSnapshot }
    $currentVersion = if ($current) { Split-Path -Path $current -Parent }
    $cutoff = $Now.UtcDateTime.AddDays(-7)
    if (!(Test-RainfallRetentionPhysicalPath $workspacePath) -or !(Test-RainfallRetentionPhysicalPath $runtime) -or
        !(Test-RainfallRetentionPhysicalPath $temp) -or ($current -and !(Test-RainfallRetentionChild $runtime $current))) {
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
                if ($snapshot.CreationTimeUtc -ge $cutoff -or $snapshot.LastWriteTimeUtc -ge $cutoff) { continue }
                if ($snapshot.FullName.Equals($current, [StringComparison]::OrdinalIgnoreCase) -or
                    (Test-RainfallBrowserRetentionProtected $snapshot.FullName $processLines $ProtectedPaths)) { $report.protected++; continue }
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
                    if (!(Test-RainfallRetentionContents $snapshot.FullName $mediaJunction $cutoff)) { $report.unsafe++; continue }
                    $media = Get-Item -LiteralPath $mediaJunction -Force -ErrorAction SilentlyContinue
                    if ($media -and $media.LinkType -eq 'Junction') {
                        Remove-Item -LiteralPath $mediaJunction -Force -ErrorAction Stop
                    }
                    if (!(Test-RainfallRetentionContents $snapshot.FullName)) { $report.unsafe++; continue }
                    Remove-Item -LiteralPath $snapshot.FullName -Recurse -Force -ErrorAction Stop
                    $report.snapshotsRemoved++
                } catch { $report.errors++ }
            }
            if ($version.CreationTimeUtc -ge $cutoff -or
                $version.FullName.Equals($currentVersion, [StringComparison]::OrdinalIgnoreCase) -or
                (Test-RainfallBrowserRetentionProtected $version.FullName $processLines $ProtectedPaths)) { continue }
            $versionNames = @(Get-ChildItem -LiteralPath $version.FullName -Force | ForEach-Object Name)
            $marker = Join-Path $version.FullName '.dependencies-ready'
            if (!(Test-Path -LiteralPath $marker -PathType Leaf) -or !(Test-RainfallRetentionPhysicalPath $marker) -or
                (Get-Item -LiteralPath $marker).Length -gt 128) { $report.protected++; continue }
            $ready = (Get-Content -LiteralPath $marker -Raw).Trim()
            if ($ready -notmatch ('^' + [regex]::Escape(($version.Name -split '-')[-1]) + '[0-9a-f]{48}$') -or $ready -eq $CurrentLockHash) {
                $report.protected++; continue
            }
            $hasOtherChildren = @($versionNames | Where-Object { $_ -notin @('node_modules','.dependencies-ready','.prepare.lock','package-lock.json','package.json') }).Count -gt 0
            $target = $version
            if ($hasOtherChildren) {
                # Some historical runtimes contain unclassified QA results and snapshots. A verified dependency copy
                # can be rebuilt from the pinned lockfile while those sibling directories stay available.
                $lockfile = Join-Path $version.FullName 'package-lock.json'
                $modules = Join-Path $version.FullName 'node_modules'
                if ($CurrentLockHash -notmatch '^[0-9a-f]{64}$' -or
                    !(Test-RainfallRetentionPhysicalPath $lockfile) -or !(Test-Path -LiteralPath $lockfile -PathType Leaf) -or
                    !(Test-RainfallRetentionPhysicalPath $modules) -or !(Test-Path -LiteralPath $modules -PathType Container) -or
                    (Get-FileHash -LiteralPath $lockfile -Algorithm SHA256).Hash -ine $ready -or
                    (Get-Item -LiteralPath $marker).LastWriteTimeUtc -gt $cutoff -or
                    (Get-ChildItem -LiteralPath $version.FullName -Directory -Filter 'source-*' -Force |
                        Where-Object { $_.CreationTimeUtc -gt $cutoff -or $_.LastWriteTimeUtc -gt $cutoff } | Select-Object -First 1)) {
                    $report.protected++; continue
                }
                $target = Get-Item -LiteralPath $modules -Force
                if ($target.LastWriteTimeUtc -gt $cutoff) { continue }
            }
            $lock = $null
            try {
                $preparePath = Join-Path $version.FullName '.prepare.lock'
                if (!(Test-RainfallRetentionPhysicalPath $preparePath)) { $report.unsafe++; continue }
                $lock = [IO.File]::Open($preparePath, 'Open', 'ReadWrite', 'None')
                if (!(Test-RainfallRetentionContents $target.FullName '' $cutoff)) { $report.unsafe++; continue }
                if (!$hasOtherChildren) { $lock.Dispose(); $lock = $null }
                Remove-Item -LiteralPath $target.FullName -Recurse -Force -ErrorAction Stop
                $report.dependenciesRemoved++
                if ($hasOtherChildren) { $report.detachedDependenciesRemoved++ }
            } catch { $report.errors++ }
            finally { if ($lock) { $lock.Dispose() } }
        }
    }

    if (Test-Path -LiteralPath $temp -PathType Container) {
        foreach ($item in Get-ChildItem -LiteralPath $temp -Directory -Force) {
            if ($item.Name -notmatch '^(?:rainfall-(?:fanqie-download|fanqie-test|offline-acceptance|public-login)|electron-download|playwright-artifacts|playwright_chromiumdev_profile)-[A-Za-z0-9]{6}$' -or
                $item.LastWriteTimeUtc -ge $cutoff) { continue }
            try {
                if (!(Test-RainfallRetentionPhysicalPath $item.FullName) -or
                    !(Test-RainfallRetentionContents $item.FullName)) { $report.unsafe++; continue }
                if ($item.Name -like 'rainfall-public-login-*' -or ($item.Name -like 'playwright_chromiumdev_profile-*' -and
                    ((Test-Path -LiteralPath (Join-Path $item.FullName 'Default/Login Data')) -or
                     (Test-Path -LiteralPath (Join-Path $item.FullName 'Default/Network/Cookies'))))) { $report.protected++; continue }
                if ($item.Name -like 'electron-download-*' -and
                    (Get-ChildItem -LiteralPath $item.FullName -Force | Where-Object {
                        $_.PSIsContainer -or $_.Name -notmatch '^electron-v[\d.]+(?:-[a-z0-9.]+)?-win32-x64\.zip$'
                    } | Select-Object -First 1)) { $report.unsafe++; continue }
                if (Test-RainfallBrowserRetentionProtected $item.FullName $processLines $ProtectedPaths) { $report.protected++; continue }
                $latest = @(Get-ChildItem -LiteralPath $item.FullName -Recurse -Force | Where-Object LastWriteTimeUtc -ge $cutoff | Select-Object -First 1)
                if ($latest.Count) { continue }
                Remove-Item -LiteralPath $item.FullName -Recurse -Force -ErrorAction Stop
                $report.tempRemoved++
            } catch { $report.errors++ }
        }
    }

    [pscustomobject]$report
}
