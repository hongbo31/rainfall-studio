#Requires -Version 7.0
. (Join-Path $PSScriptRoot 'Build-ArtifactRetention.ps1')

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
            $file.LastWriteTimeUtc -gt $Cutoff) { return $false }
        $owner = Get-Content -LiteralPath $marker -Raw -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
        if ($owner.kind -ne 'rainfall-browser-source-snapshot' -or $owner.format -ne 1 -or
            $owner.snapshotId -cne $Snapshot.Name -or $owner.runtimeId -cne $Snapshot.Parent.Name -or
            $owner.createdUtcTicks -isnot [long]) { return $false }
        $created = [DateTime]::new($owner.createdUtcTicks, [DateTimeKind]::Utc)
        return $created -le $Cutoff -and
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


function Open-RainfallBrowserWorkspaceLease {
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$Workspace)
    if (![IO.Path]::IsPathFullyQualified($Workspace) -or !(Test-RainfallRetentionPhysicalPath $Workspace)) {
        throw 'Preview workspace must be a verified physical directory.'
    }
    if (!(Test-Path -LiteralPath $Workspace -PathType Container)) {
        [void][IO.Directory]::CreateDirectory($Workspace)
    }
    $lease = Join-Path $Workspace '.rainfall-browser-retention.lock'
    if (!(Test-RainfallRetentionPhysicalPath $lease)) { throw 'Preview workspace lock is not a physical file.' }
    try { [IO.File]::Open($lease, 'OpenOrCreate', 'ReadWrite', 'None') }
    catch [IO.IOException] { return $null }
}

function Get-RainfallBrowserDisposableCaches([string]$Workspace) {
    $cache = Join-Path $Workspace 'cache'
    foreach ($entry in @(
        @{ Path = (Join-Path $cache 'npm'); Pattern = '^_cacache$' },
        @{ Path = (Join-Path $cache 'electron'); Pattern = '^[0-9a-f]{64}$' },
        @{ Path = (Join-Path $cache 'node-gyp'); Pattern = '^\d+\.\d+\.\d+$' }
    )) {
        if (!(Test-RainfallRetentionPhysicalPath $entry.Path) -or
            !(Test-Path -LiteralPath $entry.Path -PathType Container)) { continue }
        Get-ChildItem -LiteralPath $entry.Path -Directory -Force -ErrorAction Stop |
            Where-Object { $_.Name -cmatch $entry.Pattern -and !($_.Attributes -band [IO.FileAttributes]::ReparsePoint) }
    }
}


function Test-RainfallBrowserCacheLayout([IO.DirectoryInfo]$Entry, [string]$Relative) {
    $contents = @(Get-ChildItem -LiteralPath $Entry.FullName -Force -ErrorAction Stop |
        Where-Object Name -ne '.rainfall-browser-cache')
    if ($Relative -eq 'cache/npm/_cacache') {
        return 'content-v2' -in $contents.Name -and 'index-v5' -in $contents.Name -and
            @($contents | Where-Object { !$_.PSIsContainer -or $_.Name -cnotin @('content-v2','index-v5','tmp') }).Count -eq 0
    }
    if ($Relative.StartsWith('cache/electron/', [StringComparison]::Ordinal)) {
        return @($contents | Where-Object Name -cmatch '^electron-v\d+\.\d+\.\d+-win32-x64\.zip$').Count -eq 1 -and
            @($contents | Where-Object { $_.PSIsContainer -or $_.Name -cnotmatch '^(?:electron-v\d+\.\d+\.\d+-win32-x64\.zip|SHASUMS256\.txt)$' }).Count -eq 0
    }
    if ($Relative.StartsWith('cache/node-gyp/', [StringComparison]::Ordinal)) {
        return 'include' -in $contents.Name -and 'installVersion' -in $contents.Name -and
            @($contents | Where-Object Name -cnotin @('include','x64','installVersion')).Count -eq 0
    }
    $false
}

function Sync-RainfallBrowserCacheOwnership {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$Workspace,
        [string]$NodeVersion,
        [string]$ElectronVersion
    )
    # Only call while holding the producer's workspace lease, after installing dependencies.
    $root = Get-RainfallRetentionPath $Workspace
    foreach ($entry in Get-RainfallBrowserDisposableCaches $root) {
        $relative = [IO.Path]::GetRelativePath($root, $entry.FullName).Replace('\', '/')
        $used = $relative -eq 'cache/npm/_cacache' -or
            ($NodeVersion -and $relative -eq "cache/node-gyp/$NodeVersion") -or
            ($ElectronVersion -and $relative.StartsWith('cache/electron/', [StringComparison]::Ordinal) -and
                (Test-Path -LiteralPath (Join-Path $entry.FullName "electron-v$ElectronVersion-win32-x64.zip") -PathType Leaf))
        if (!$used -or !(Test-RainfallBrowserCacheLayout $entry $relative)) { continue }
        $marker = Join-Path $entry.FullName '.rainfall-browser-cache'
        if (!(Test-RainfallRetentionPhysicalPath $marker)) { continue }
        if (Test-Path -LiteralPath $marker) {
            $existing = Get-Item -LiteralPath $marker -Force -ErrorAction Stop
            if ($existing.PSIsContainer -or $existing.Length -gt 512 -or
                (Get-Content -LiteralPath $marker -Raw -ErrorAction Stop).Trim() -ne $relative) { continue }
            $existing.LastWriteTimeUtc = [datetime]::UtcNow
        } else {
            $file = [IO.File]::Open($marker, 'CreateNew', 'Write', 'None')
            try {
                $body = [Text.Encoding]::UTF8.GetBytes($relative)
                $file.Write($body); $file.Flush($true)
            } finally { $file.Dispose() }
        }
    }
}

function Get-RainfallBrowserArtifactTree([IO.DirectoryInfo]$Directory, [string]$AllowedJunction = '') {
    $pending = [Collections.Generic.Stack[IO.DirectoryInfo]]::new()
    $pending.Push($Directory)
    $latest = $Directory.LastWriteTimeUtc
    $bytes = 0L
    while ($pending.Count) {
        foreach ($item in $pending.Pop().EnumerateFileSystemInfos()) {
            if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
                if (!$AllowedJunction -or $item.FullName -ne $AllowedJunction -or $item.LinkType -ne 'Junction') {
                    throw [IO.InvalidDataException]::new("Preview artifact contains a link: $($item.FullName)")
                }
                continue
            }
            if ($item.Name -eq '.git') { throw [IO.InvalidDataException]::new("Preview artifact contains a Git working directory or worktree pointer: $($item.FullName)") }
            if ($item.LastWriteTimeUtc -gt $latest) { $latest = $item.LastWriteTimeUtc }
            if ($item -is [IO.DirectoryInfo]) { $pending.Push($item) }
            elseif ($item -is [IO.FileInfo]) {
                $bytes += $item.Length
            }
        }
    }
    [pscustomobject]@{ LatestWriteUtc = $latest; Bytes = $bytes }
}

function Invoke-RainfallBrowserArtifactRetention {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$Workspace,
        [string]$CurrentSnapshot,
        [Parameter(Mandatory)][string]$BuildCacheRoot,
        [string]$CurrentBuildFingerprint,
        [DateTimeOffset]$Now = [DateTimeOffset]::UtcNow,
        [string[]]$ProcessCommandLines = $null,
        [switch]$DryRun
    )
    $report = [ordered]@{ snapshotsScanned = 0; snapshotsRemoved = 0; dependenciesRemoved = 0; tempRemoved = 0;
        buildCachesRemoved = 0; downloadCachesRemoved = 0; eligible = 0; bytesEligible = 0L; bytesRemoved = 0L;
        protected = 0; unsafe = 0; errors = 0; busy = $false; eligiblePaths = [Collections.Generic.List[string]]::new();
        failures = [Collections.Generic.List[object]]::new() }
    if (![IO.Path]::IsPathFullyQualified($Workspace) -or ![IO.Path]::IsPathFullyQualified($BuildCacheRoot)) {
        $report.unsafe++; return [pscustomobject]$report
    }
    $workspacePath = Get-RainfallRetentionPath $Workspace
    $runtime = Join-Path $workspacePath 'runtime'
    $temp = Join-Path $workspacePath 'temp'
    $cache = Get-RainfallRetentionPath $BuildCacheRoot
    $current = if ($CurrentSnapshot) { Get-RainfallRetentionPath $CurrentSnapshot } else { '' }
    $cutoff = $Now.UtcDateTime.AddDays(-7)
    if (!(Test-RainfallRetentionPhysicalPath $workspacePath) -or !(Test-RainfallRetentionPhysicalPath $runtime) -or
        !(Test-RainfallRetentionPhysicalPath $temp) -or !(Test-RainfallRetentionPhysicalPath $cache) -or
        ($current -and (!(Test-RainfallRetentionChild $runtime $current) -or ![IO.Path]::IsPathFullyQualified($CurrentSnapshot))) -or
        ($CurrentBuildFingerprint -and $CurrentBuildFingerprint -cnotmatch '^[0-9a-f]{64}$')) {
        $report.unsafe++; return [pscustomobject]$report
    }
    if (!(Test-Path -LiteralPath $workspacePath -PathType Container)) { return [pscustomobject]$report }
    function Add-PreviewRetentionFailure([string]$Path, [string]$Message, [switch]$Unsafe) {
        if ($Unsafe) { $report.unsafe++ } else { $report.errors++ }
        if ($report.failures.Count -lt 16) { $report.failures.Add([pscustomobject]@{ path = $Path; reason = $Message }) }
    }
    $lease = $null
    try {
        if (!$DryRun) {
            $lease = Open-RainfallBrowserWorkspaceLease $workspacePath
            if (!$lease) { $report.busy = $true; return [pscustomobject]$report }
        }
        $processLines = Get-RainfallRetentionProcessLines $ProcessCommandLines
        $protection = if ($null -eq $ProcessCommandLines) { Get-RainfallArtifactProtection }
        function Test-PreviewArtifactProtected([string]$Path) {
            (Test-RainfallRetentionActive $Path $processLines) -or
                ($protection -and (Test-RainfallArtifactProtected $Path $protection))
        }
        function Remove-PreviewArtifact([IO.DirectoryInfo]$Directory, [string]$Counter, [string]$AllowedJunction = '') {
            if (!(Test-RainfallRetentionPhysicalPath $Directory.FullName) -or
                (Test-PreviewArtifactProtected $Directory.FullName)) { $report.protected++; return }
            $tree = Get-RainfallBrowserArtifactTree $Directory $AllowedJunction
            if ($tree.LatestWriteUtc -gt $cutoff) { return }
            $report.eligible++
            $report.bytesEligible += $tree.Bytes
            $report.eligiblePaths.Add($Directory.FullName)
            if ($DryRun) { return }
            if (!(Test-RainfallRetentionPhysicalPath $Directory.FullName) -or
                (Test-RainfallRetentionActive $Directory.FullName (Get-RainfallRetentionProcessLines $ProcessCommandLines))) {
                $report.protected++; return
            }
            $tree = Get-RainfallBrowserArtifactTree (Get-Item -LiteralPath $Directory.FullName -Force -ErrorAction Stop) $AllowedJunction
            if ($tree.LatestWriteUtc -gt $cutoff) { $report.protected++; return }
            if ($AllowedJunction) {
                $link = Get-Item -LiteralPath $AllowedJunction -Force -ErrorAction SilentlyContinue
                if ($link -and $link.LinkType -eq 'Junction') {
                    Remove-Item -LiteralPath $link.FullName -Force -ErrorAction Stop
                }
            }
            if (!(Test-RainfallRetentionContents $Directory.FullName)) { $report.unsafe++; return }
            Remove-Item -LiteralPath $Directory.FullName -Recurse -Force -ErrorAction Stop
            $report[$Counter]++
            $report.bytesRemoved += $tree.Bytes
        }

        $versions = @(if (Test-Path -LiteralPath $runtime -PathType Container) {
            Get-ChildItem -LiteralPath $runtime -Directory -Force -ErrorAction Stop |
                Where-Object { $_.Name -cmatch '^win32-x64-24\.\d+\.\d+-[0-9a-f]{16}$' -and
                    (Test-RainfallRetentionPhysicalPath $_.FullName) }
        })
        if (!$current) {
            $current = ($versions | ForEach-Object { Get-ChildItem -LiteralPath $_.FullName -Directory -Filter 'source-*' -Force } |
                Where-Object { $_.Name -cmatch '^source-[0-9a-f]{8}$' -and
                    (Test-RainfallRetentionPhysicalPath $_.FullName) -and
                    (Test-RainfallBrowserSnapshotMarker $_ $Now.UtcDateTime) } |
                Sort-Object CreationTimeUtc -Descending | Select-Object -First 1).FullName
        }
        $currentVersion = if ($current) { Split-Path -Path $current -Parent }
        $lockedProducer = $false
        foreach ($version in $versions) {
            $prepareLock = $null
            try {
                $prepareLockPath = Join-Path $version.FullName '.prepare.lock'
                if (Test-Path -LiteralPath $prepareLockPath) {
                    if (!(Test-RainfallRetentionPhysicalPath $prepareLockPath)) { $report.unsafe++; continue }
                    try { $prepareLock = [IO.File]::Open($prepareLockPath, 'Open', 'ReadWrite', 'None') }
                    catch [IO.IOException] { $lockedProducer = $true; $report.protected++; continue }
                }
                foreach ($snapshot in Get-ChildItem -LiteralPath $version.FullName -Directory -Filter 'source-*' -Force) {
                    $report.snapshotsScanned++
                    if ($snapshot.Name -cnotmatch '^source-[0-9a-f]{8}$' -or
                        !(Test-RainfallRetentionChild $version.FullName $snapshot.FullName) -or
                        !(Test-RainfallRetentionPhysicalPath $snapshot.FullName)) { $report.unsafe++; continue }
                    if ($snapshot.CreationTimeUtc -gt $cutoff) { continue }
                    if ($snapshot.FullName -eq $current -or (Test-PreviewArtifactProtected $snapshot.FullName)) {
                        $report.protected++; continue
                    }
                    $names = @(Get-ChildItem -LiteralPath $snapshot.FullName -Force | ForEach-Object Name)
                    if ('.rainfall-source-owner.json' -in $names) {
                        $owned = Test-RainfallBrowserSnapshotMarker $snapshot $cutoff
                    } else {
                        $owned = ('src' -in $names) -and ('package.json' -in $names) -and
                            @($names | Where-Object { $_ -notin @('assets','build','scripts','src','templates','tools','package.json','package-lock.json','tsconfig.json') }).Count -eq 0
                    }
                    if (!$owned) { $report.unsafe++; continue }
                    try {
                        Remove-PreviewArtifact $snapshot snapshotsRemoved (Join-Path $snapshot.FullName 'tools/media')
                    } catch { Add-PreviewRetentionFailure $snapshot.FullName $_.Exception.Message -Unsafe }
                }
                if ($version.CreationTimeUtc -gt $cutoff -or $version.FullName -eq $currentVersion -or
                    (Test-PreviewArtifactProtected $version.FullName) -or !$prepareLock) { continue }
                $versionNames = @(Get-ChildItem -LiteralPath $version.FullName -Force | ForEach-Object Name)
                $marker = Join-Path $version.FullName '.dependencies-ready'
                if (@($versionNames | Where-Object { $_ -notin @('node_modules','.dependencies-ready','.prepare.lock','package-lock.json','package.json') }).Count -gt 0 -or
                    !(Test-Path -LiteralPath $marker -PathType Leaf) -or
                    !(Test-RainfallRetentionPhysicalPath $marker) -or
                    (Get-Item -LiteralPath $marker -Force).Length -gt 512 -or
                    (Get-Content -LiteralPath $marker -Raw).Trim() -notmatch ('^' + [regex]::Escape(($version.Name -split '-')[-1]) + '[0-9a-f]{48}$')) {
                    $report.protected++; continue
                }
                $prepareLock.Dispose(); $prepareLock = $null
                Remove-PreviewArtifact $version dependenciesRemoved
            } catch { Add-PreviewRetentionFailure $version.FullName $_.Exception.Message }
            finally { if ($prepareLock) { $prepareLock.Dispose() } }
        }

        if (Test-Path -LiteralPath $temp -PathType Container) {
            foreach ($item in Get-ChildItem -LiteralPath $temp -Directory -Force) {
                if ($item.Name -cnotmatch '^(?:rainfall-(?:fanqie-download|fanqie-test|offline-acceptance|public-login)|playwright-artifacts|playwright_chromiumdev_profile)-[A-Za-z0-9]{6}$' -or
                    $item.LastWriteTimeUtc -gt $cutoff) { continue }
                try { Remove-PreviewArtifact $item tempRemoved }
                catch [IO.InvalidDataException] { Add-PreviewRetentionFailure $item.FullName $_.Exception.Message -Unsafe }
                catch { Add-PreviewRetentionFailure $item.FullName $_.Exception.Message }
            }
        }

        if (Test-Path -LiteralPath $cache -PathType Container) {
            $entries = @(Get-ChildItem -LiteralPath $cache -Directory -Force | Where-Object {
                $_.Name -cmatch '^[0-9a-f]{64}$' -and (Test-RainfallRetentionPhysicalPath $_.FullName)
            })
            $readyEntries = foreach ($entry in $entries) {
                $marker = Join-Path $entry.FullName '.build-ready'
                if (!(Test-Path -LiteralPath $marker -PathType Leaf) -or !(Test-RainfallRetentionPhysicalPath $marker) -or
                    (Get-Item -LiteralPath $marker -Force).Length -gt 512 -or
                    (Get-Content -LiteralPath $marker -Raw).Trim() -ne $entry.Name) { continue }
                $entry
            }
            if (!$CurrentBuildFingerprint) {
                $CurrentBuildFingerprint = ($readyEntries |
                    Sort-Object { (Get-Item -LiteralPath (Join-Path $_.FullName '.build-ready')).LastWriteTimeUtc } -Descending |
                    Select-Object -First 1).Name
            }
            foreach ($item in $readyEntries) {
                if ($item.Name -eq $CurrentBuildFingerprint -or $item.CreationTimeUtc -gt $cutoff) { continue }
                try {
                    $names = @(Get-ChildItem -LiteralPath $item.FullName -Force | ForEach-Object Name)
                    if (@($names | Where-Object { $_ -notin @('.build-ready','build') }).Count -gt 0) {
                        $report.protected++; continue
                    }
                    Remove-PreviewArtifact $item buildCachesRemoved
                } catch { Add-PreviewRetentionFailure $item.FullName $_.Exception.Message }
            }
        }
        if (!$lockedProducer) {
            foreach ($item in Get-RainfallBrowserDisposableCaches $workspacePath) {
                $marker = Join-Path $item.FullName '.rainfall-browser-cache'
                try {
                    if ($item.LastWriteTimeUtc -gt $cutoff) { continue }
                    $relative = [IO.Path]::GetRelativePath($workspacePath, $item.FullName).Replace('\', '/')
                    if (!(Test-RainfallBrowserCacheLayout $item $relative) -or
                        !(Test-RainfallRetentionPhysicalPath $marker)) { $report.unsafe++; continue }
                    if (Test-Path -LiteralPath $marker) {
                        $registered = Get-Item -LiteralPath $marker -Force -ErrorAction Stop
                        if ($registered.PSIsContainer -or $registered.Length -gt 512 -or
                            (Get-Content -LiteralPath $marker -Raw -ErrorAction Stop).Trim() -cne $relative) {
                            $report.unsafe++; continue
                        }
                        if ($registered.LastWriteTimeUtc -gt $cutoff) { continue }
                    }
                    Remove-PreviewArtifact $item downloadCachesRemoved
                } catch { Add-PreviewRetentionFailure $item.FullName $_.Exception.Message }
            }
        }
    } catch { Add-PreviewRetentionFailure $workspacePath $_.Exception.Message }
    finally { if ($lease) { $lease.Dispose() } }
    [pscustomobject]$report
}
