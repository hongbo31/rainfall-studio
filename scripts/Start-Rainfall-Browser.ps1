#Requires -Version 7.0
[CmdletBinding()]
param(
    [switch] $BuildOnly
)

$ErrorActionPreference = 'Stop'
$source = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
. (Join-Path $PSScriptRoot 'Browser-ArtifactRetention.ps1')
. (Join-Path $PSScriptRoot 'Build-QaArtifactRetention.ps1')
$workspace = if ($env:RAINFALL_WEB_WORKSPACE) {
    [IO.Path]::GetFullPath($env:RAINFALL_WEB_WORKSPACE, $source)
} else {
    Join-Path (Split-Path $source -Parent) ((Split-Path $source -Leaf) + '-browser-dev')
}
$workspace = [IO.Path]::TrimEndingDirectorySeparator($workspace)
if ($workspace.Equals($source, [StringComparison]::OrdinalIgnoreCase) -or
    $workspace.StartsWith($source + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
    throw 'Choose a browser workspace separate from the source folder.'
}

$nodeDirectory = if ($env:RAINFALL_NODE_DIR) {
    [IO.Path]::GetFullPath($env:RAINFALL_NODE_DIR, $source)
} else {
    $localNode = Join-Path $workspace 'tools/node'
    if (Test-Path -LiteralPath (Join-Path $localNode 'npm.cmd')) {
        $localNode
    } else {
        $npmCommand = Get-Command npm.cmd -ErrorAction SilentlyContinue
        if (!$npmCommand) { throw 'Install Node.js 24 x64 with npm, or set RAINFALL_NODE_DIR.' }
        Split-Path $npmCommand.Source -Parent
    }
}
$node = Join-Path $nodeDirectory 'node.exe'
$npm = Join-Path $nodeDirectory 'npm.cmd'
if (!(Test-Path -LiteralPath $node) -or !(Test-Path -LiteralPath $npm)) {
    throw 'Use Node.js 24 x64 with npm, or set RAINFALL_NODE_DIR to the folder containing node.exe and npm.cmd.'
}
$version = & $node -p 'process.platform + "-" + process.arch + "-" + process.versions.node'
if ($LASTEXITCODE -ne 0 -or $version -notmatch '^win32-x64-24\.') {
    throw 'Rainfall Studio requires Node.js 24 x64 on Windows.'
}

$lockfile = Join-Path $source 'package-lock.json'
$lockHash = (Get-FileHash -LiteralPath $lockfile -Algorithm SHA256).Hash.ToLowerInvariant()
$dependencies = Join-Path $workspace ('runtime/' + $version + '-' + $lockHash.Substring(0, 16))
$env:Path = "$nodeDirectory;$env:Path"
$env:npm_config_cache = Join-Path $workspace 'cache/npm'
$env:npm_config_prefer_offline = 'true'
$env:npm_package_config_node_gyp_devdir = Join-Path $workspace 'cache/node-gyp'
$env:electron_config_cache = Join-Path $workspace 'cache/electron'
$env:TEMP = $env:TMP = Join-Path $workspace 'temp'
$workspaceLease = $null
$leaseDeadline = [DateTimeOffset]::UtcNow.AddSeconds(45)
do {
    $workspaceLease = Open-RainfallBrowserWorkspaceLease -Workspace $workspace
    if (!$workspaceLease) { Start-Sleep -Milliseconds 500 }
} while (!$workspaceLease -and [DateTimeOffset]::UtcNow -lt $leaseDeadline)
if (!$workspaceLease) { throw 'Another Rainfall maintenance or startup operation is using this workspace.' }
try {
New-Item -ItemType Directory -Path $dependencies,$env:TEMP -Force | Out-Null

# Hold the dependency lock only while preparing the pinned runtime.
try {
    $prepareLock = [IO.File]::Open((Join-Path $dependencies '.prepare.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
} catch {
    throw 'Another Rainfall startup is preparing dependencies. Wait for it to finish, then retry.'
}
try {
    $ready = Join-Path $dependencies '.dependencies-ready'
    $electron = Join-Path $dependencies 'node_modules/electron/dist/electron.exe'
    if (!(Test-Path -LiteralPath $ready) -or !(Test-Path -LiteralPath $electron)) {
        Copy-Item -LiteralPath (Join-Path $source 'package.json'),$lockfile -Destination $dependencies -Force
        Push-Location -LiteralPath $dependencies
        try {
            # The lockfile supplies Windows prebuilt bindings. npm's implicit node-gyp install
            # would try to rebuild better-sqlite3 even though the shipped binding is available.
            & $npm ci --ignore-scripts --no-audit --no-fund
            if ($LASTEXITCODE -ne 0) { throw 'npm ci failed.' }
            & $node 'node_modules/electron/install.js'
            if ($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath $electron)) { throw 'Electron runtime installation failed.' }
            Set-Content -LiteralPath $ready -Value $lockHash -Encoding utf8NoBOM
            $electronVersion = (Get-Content -LiteralPath (Join-Path $dependencies 'node_modules/electron/package.json') -Raw |
                ConvertFrom-Json).version
            try { Sync-RainfallBrowserCacheOwnership -Workspace $workspace -NodeVersion ($version -split '-')[2] -ElectronVersion $electronVersion }
            catch { Write-Warning "Could not register preview caches: $($_.Exception.Message)" }
        } finally {
            Pop-Location
        }
    }
} finally {
    $prepareLock.Dispose()
}
(Get-Item -LiteralPath $ready).LastWriteTimeUtc = [datetime]::UtcNow

# Each launch reads a private snapshot so a rebuild cannot change files an active session uses.
$snapshot = Join-Path $dependencies ('source-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path $snapshot | Out-Null
New-RainfallBrowserSnapshotMarker -Snapshot $snapshot
foreach ($name in @('src','assets','scripts','templates','package.json','package-lock.json','tsconfig.json')) {
    Copy-Item -LiteralPath (Join-Path $source $name) -Destination $snapshot -Recurse
}
# Keep each running browser session on its own source snapshot, but reuse the compiled
# desktop output when the exact staged inputs are unchanged.
$originalSmsApkDirectory = $env:RAINFALL_SMS_APK_DIR
$resolvedSmsApkDirectory = if ($originalSmsApkDirectory) {
    [IO.Path]::GetFullPath($originalSmsApkDirectory, $source)
} else {
    Join-Path (Split-Path $source -Parent) ((Split-Path $source -Leaf) + '-build/android-sms')
}
$env:RAINFALL_SMS_APK_DIR = $resolvedSmsApkDirectory
$fingerprintParts = [System.Collections.Generic.List[string]]::new()
$fingerprintParts.Add("node=$version")
$fingerprintParts.Add("lock=$lockHash")
$fingerprintParts.Add("updateFeed=$($env:RAINFALL_UPDATE_FEED_URL)")
$fingerprintParts.Add("membershipEnabled=$($env:RAINFALL_MEMBERSHIP_ENABLED)")
$fingerprintParts.Add("membershipRelease=$($env:RAINFALL_MEMBERSHIP_RELEASE_URL)")
foreach ($name in @('src','assets','scripts','templates','package.json','package-lock.json','tsconfig.json')) {
    $item = Join-Path $snapshot $name
    if (Test-Path -LiteralPath $item -PathType Container) {
        $inputs = Get-ChildItem -LiteralPath $item -File -Recurse -Force | Sort-Object FullName
    } else {
        $inputs = @(Get-Item -LiteralPath $item -Force)
    }
    foreach ($file in $inputs) {
        $relative = [IO.Path]::GetRelativePath($snapshot, $file.FullName).Replace('\','/')
        $digest = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
        $fingerprintParts.Add("$relative=$digest")
    }
}
foreach ($name in @('Rainfall-Remote-Assist.apk','Rainfall-Remote-Assist.apk.sha256','Rainfall-SMS.apk','Rainfall-SMS.apk.sha256')) {
    $file = Join-Path $resolvedSmsApkDirectory $name
    if (Test-Path -LiteralPath $file -PathType Leaf) {
        $digest = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant()
        $fingerprintParts.Add("sms/$name=$digest")
    }
}
$fingerprintText = [string]::Join("`n", [string[]]$fingerprintParts)
$buildFingerprint = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($fingerprintText))).ToLowerInvariant()
$configuredBuildCache = if ($env:RAINFALL_WEB_BUILD_CACHE) {
    [IO.Path]::GetFullPath($env:RAINFALL_WEB_BUILD_CACHE, $source)
} else {
    Join-Path (Split-Path $source -Parent) ((Split-Path $source -Leaf) + '-build/browser-preview-builds')
}
$buildCache = Join-Path $configuredBuildCache $buildFingerprint
$buildCacheMarker = Join-Path $buildCache '.build-ready'
$requiredBuildFiles = @(
    'build/main.cjs','build/preload.cjs','build/core.cjs','build/dot-inbox-host.cjs',
    'build/vault.cjs','build/api-credentials.cjs','build/live-music.cjs','build/quality.cjs',
    'build/tme-browser.cjs','build/file-retention.cjs','build/ui/index.html'
)
$cacheHit = $false
if (Test-Path -LiteralPath $buildCacheMarker -PathType Leaf) {
    $markerMatches = (Get-Content -LiteralPath $buildCacheMarker -Raw).Trim() -eq $buildFingerprint
    $missingBuildFiles = @($requiredBuildFiles | Where-Object { !(Test-Path -LiteralPath (Join-Path $buildCache $_) -PathType Leaf) })
    $cacheHit = $markerMatches -and $missingBuildFiles.Count -eq 0 -and
        (Test-Path -LiteralPath (Join-Path $buildCache 'build/ui/assets') -PathType Container)
}
if ($cacheHit) {
    try {
        Copy-Item -LiteralPath (Join-Path $buildCache 'build') -Destination $snapshot -Recurse
        (Get-Item -LiteralPath $buildCacheMarker).LastWriteTimeUtc = [datetime]::UtcNow
    }
    catch { $cacheHit = $false; Write-Warning 'The reusable build cache could not be copied; rebuilding this private session.' }
}
if ($cacheHit) { Write-Output "RAINFALL_BUILD_CACHE=hit:$buildFingerprint" }
else { Write-Output "RAINFALL_BUILD_CACHE=miss:$buildFingerprint" }
# The source runtime uses the same bundled media tool layout as the portable release.
$mediaTools = if ($env:RAINFALL_MEDIA_TOOLS) {
    [IO.Path]::GetFullPath($env:RAINFALL_MEDIA_TOOLS, $source)
} else {
    Join-Path $workspace 'tools/media'
}
if ((Test-Path -LiteralPath (Join-Path $mediaTools 'ffmpeg.exe')) -and
    (Test-Path -LiteralPath (Join-Path $mediaTools 'ffprobe.exe'))) {
    $tools = Join-Path $snapshot 'tools'
    New-Item -ItemType Directory -Path $tools -Force | Out-Null
    $mediaLink = Join-Path $tools 'media'
    if (!(Test-Path -LiteralPath $mediaLink)) { New-Item -ItemType Junction -Path $mediaLink -Target $mediaTools | Out-Null }
} else {
    Write-Warning 'For audio import and video export, set RAINFALL_MEDIA_TOOLS to a folder containing ffmpeg.exe and ffprobe.exe.'
}
if (!$cacheHit) {
    Push-Location -LiteralPath $snapshot
    try {
        & $node 'scripts/build-desktop.mjs'
        if ($LASTEXITCODE -ne 0) { throw 'Rainfall Studio build failed.' }
    } finally {
        Pop-Location
        $env:RAINFALL_SMS_APK_DIR = $originalSmsApkDirectory
    }
    $cacheTemp = Join-Path $configuredBuildCache ('.building-' + $buildFingerprint + '-' + [guid]::NewGuid().ToString('N'))
    try {
        New-Item -ItemType Directory -Path $configuredBuildCache -Force | Out-Null
        New-Item -ItemType Directory -Path $cacheTemp | Out-Null
        Copy-Item -LiteralPath (Join-Path $snapshot 'build') -Destination $cacheTemp -Recurse
        Set-Content -LiteralPath (Join-Path $cacheTemp '.build-ready') -Value $buildFingerprint -Encoding utf8NoBOM
        try { [IO.Directory]::Move($cacheTemp, $buildCache) }
        catch {
            $publishedMarker = Test-Path -LiteralPath $buildCacheMarker -PathType Leaf
            $publishedMissingFiles = @($requiredBuildFiles | Where-Object { !(Test-Path -LiteralPath (Join-Path $buildCache $_) -PathType Leaf) })
            if (!$publishedMarker -or $publishedMissingFiles.Count -gt 0) { Write-Warning 'The compiled build could not be added to the reusable cache; this session will use its private build.' }
            Remove-Item -LiteralPath $cacheTemp -Recurse -Force
        }
    } catch {
        if (Test-Path -LiteralPath $cacheTemp -PathType Container) {
            try { Remove-Item -LiteralPath $cacheTemp -Recurse -Force } catch { }
        }
        Write-Warning 'The reusable build cache could not be written; this session will use its private build.'
    }
} else {
    $env:RAINFALL_SMS_APK_DIR = $originalSmsApkDirectory
}
$retentionToolDirectory = Join-Path $workspace 'tools/file-retention'
Assert-RainfallPhysicalPath $retentionToolDirectory
New-Item -ItemType Directory -Path $retentionToolDirectory -Force | Out-Null
$retentionToolTarget = Join-Path $retentionToolDirectory 'current.json'
Assert-RainfallPhysicalPath $retentionToolTarget
$retentionToolTemporary = Join-Path $retentionToolDirectory ('.new-' + [guid]::NewGuid().ToString('N'))
try {
    $toolHash = (Get-FileHash -LiteralPath (Join-Path $snapshot 'build/file-retention.cjs') -Algorithm SHA256).Hash
    @{ format = 1; snapshot = $snapshot; sha256 = $toolHash; fingerprint = $buildFingerprint } |
        ConvertTo-Json -Compress | Set-Content -LiteralPath $retentionToolTemporary -Encoding utf8NoBOM
    [IO.File]::Move($retentionToolTemporary, $retentionToolTarget, $true)
} finally {
    if (Test-Path -LiteralPath $retentionToolTemporary) { Remove-Item -LiteralPath $retentionToolTemporary -Force }
}
} finally { $workspaceLease.Dispose() }
Write-Output "RAINFALL_STAGED_SOURCE=$snapshot"
if ($BuildOnly) { return }

# Prefer the currently verified desktop workspace when it can be identified.
if ($env:RAINFALL_WEB_DATA_ROOT) {
    $dataRoot = [IO.Path]::GetFullPath($env:RAINFALL_WEB_DATA_ROOT, $source)
} else {
    $pointerPath = Join-Path $env:LOCALAPPDATA 'RainfallStudioLauncher/verified-desktop.json'
    if (Test-Path -LiteralPath $pointerPath) {
        $pointer = Get-Content -LiteralPath $pointerPath -Raw | ConvertFrom-Json
        $dataRoot = $pointer.dataRoot
        if ($pointer.format -ne 1 -or $pointer.validation -ne 'accepted' -or
            !$dataRoot -or ![IO.Path]::IsPathFullyQualified($dataRoot)) {
            throw 'The verified desktop pointer is invalid.'
        }
        $database = Join-Path $dataRoot 'production/library.sqlite'
        if (!(Test-Path -LiteralPath $database -PathType Leaf)) {
            throw 'The verified desktop library is unavailable.'
        }
        $stream = [IO.File]::Open($database, 'Open', 'Read', 'ReadWrite')
        try {
            $header = [byte[]]::new(100)
            if ($stream.Read($header, 0, 100) -ne 100 -or
                [Text.Encoding]::ASCII.GetString($header, 0, 16) -ne "SQLite format 3`0") {
                throw 'The verified desktop library has an invalid SQLite header.'
            }
            $schema = ([int]$header[60] -shl 24) -bor ([int]$header[61] -shl 16) -bor ([int]$header[62] -shl 8) -bor $header[63]
            if ($schema -ne 3 -or $schema -ne $pointer.schema) {
                throw 'The verified desktop library would require a schema change. Open the browser from the accepted desktop app instead.'
            }
        } finally {
            $stream.Dispose()
        }
    } else {
        $dataRoot = Join-Path $workspace 'data'
    }
}
$env:RAINFALL_DATA_ROOT = [IO.Path]::GetFullPath($dataRoot)
$env:RAINFALL_MODE = 'production'
if (!$env:RAINFALL_MEMBERSHIP_URL -and !$env:RAINFALL_MEMBERSHIP_RELEASE_URL) {
    $env:RAINFALL_MEMBERSHIP_URL = 'http://127.0.0.1:8118'
}
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
Write-Host "Rainfall data: $env:RAINFALL_DATA_ROOT"
Write-Host 'Keep this window open while using Rainfall Studio.'
$process = Start-Process -FilePath $electron -ArgumentList @(('"{0}"' -f $snapshot), '--rainfall-browser', '--rainfall-browser-fresh') `
    -WorkingDirectory $snapshot -WindowStyle Hidden -PassThru
function Invoke-BrowserRetentionSweep {
    try {
        Write-Host 'RAINFALL_BROWSER_ARTIFACT_RETENTION_START'
        $report = Invoke-RainfallBrowserArtifactRetention -Workspace $workspace -CurrentSnapshot $snapshot `
            -BuildCacheRoot $configuredBuildCache -CurrentBuildFingerprint $buildFingerprint
        Write-Host "RAINFALL_BROWSER_ARTIFACT_RETENTION $($report | ConvertTo-Json -Compress)"
        $qaBuildRoot = Join-Path (Split-Path $source -Parent) ((Split-Path $source -Leaf) + '-build')
        if (Test-Path -LiteralPath $qaBuildRoot -PathType Container) {
            $qaReport = Invoke-RainfallQaArtifactRetention -BuildRoot $qaBuildRoot
            Write-Host "RAINFALL_QA_ARTIFACT_RETENTION $($qaReport | ConvertTo-Json -Compress)"
            $buildRunReport = Invoke-RainfallBuildRunRetention -BuildRoot $qaBuildRoot
            Write-Host "RAINFALL_BUILD_RUN_RETENTION $($buildRunReport | ConvertTo-Json -Compress)"
        }
    } catch {
        Write-Warning "Browser artifact retention skipped: $($_.Exception.Message)"
    }
}
$retentionDay = Get-RainfallBeijingRetentionDay
$retentionLastSweep = [DateTimeOffset]::UtcNow
Invoke-BrowserRetentionSweep
while (!$process.WaitForExit(30000)) {
    $today = Get-RainfallBeijingRetentionDay
    $now = [DateTimeOffset]::UtcNow
    if ($today -ne $retentionDay -or $now -lt $retentionLastSweep -or $now -ge $retentionLastSweep.AddHours(1)) {
        $retentionDay = $today
        $retentionLastSweep = $now
        Invoke-BrowserRetentionSweep
    }
}
if ($process.ExitCode -eq 73) {
    throw '作品库正在被另一个 Rainfall Studio 实例使用。请从客户端或右下角托盘选择「退出应用」，然后再双击此 BAT。'
}
if ($process.ExitCode -ne 0) {
    throw 'Rainfall Studio failed to start. If the desktop app is using the same library, close it normally before trying again.'
}
