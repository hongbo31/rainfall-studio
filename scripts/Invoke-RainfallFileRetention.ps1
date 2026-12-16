#Requires -Version 7.0
[CmdletBinding()]
param([switch]$Apply, [string]$Workspace = $env:RAINFALL_WEB_WORKSPACE, [string]$BuildRoot = $env:RAINFALL_BUILD_ROOT)

$ErrorActionPreference = 'Stop'
$source = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$parent = Split-Path $source -Parent
$name = Split-Path $source -Leaf
. (Join-Path $PSScriptRoot 'Browser-ArtifactRetention.ps1')
. (Join-Path $PSScriptRoot 'Build-QaArtifactRetention.ps1')
$workspace = [IO.Path]::GetFullPath($(if ($Workspace) { $Workspace } else { Join-Path $parent "$name-browser-dev" }), $source)
$buildRoot = [IO.Path]::GetFullPath($(if ($BuildRoot) { $BuildRoot } else { Join-Path $parent "$name-build" }), $source)
if ((Test-RainfallPathOverlap $source $workspace) -or (Test-RainfallPathOverlap $source $buildRoot) -or
    (Test-RainfallPathOverlap $workspace $buildRoot)) { throw 'Invalid retention workspace boundaries.' }
Assert-RainfallPhysicalPath $workspace
Assert-RainfallPhysicalPath $buildRoot
$cache = if ($env:RAINFALL_WEB_BUILD_CACHE) { [IO.Path]::GetFullPath($env:RAINFALL_WEB_BUILD_CACHE, $source) }
else { Join-Path $buildRoot 'browser-preview-builds' }
if (!(Test-RainfallRetentionChild $buildRoot $cache)) { throw 'Preview cache is outside the registered build root.' }

function Get-FreeBytes([string]$Directory) {
    try { [IO.DriveInfo]::new([IO.Path]::GetPathRoot($Directory)).AvailableFreeSpace }
    catch { $null }
}

function Test-RetentionDiskPressure([string]$Directory) {
    try {
        $drive = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($Directory))
        $free = $drive.AvailableFreeSpace
        $free -lt 20GB -or $free -lt ($drive.TotalSize / 10)
    } catch { $null }
}

$started = [DateTimeOffset]::UtcNow
$receipt = [ordered]@{ startedAt = $started.ToString('o'); dryRun = !$Apply; buildFreeBefore = Get-FreeBytes $buildRoot
    workspaceFreeBefore = Get-FreeBytes $workspace; errors = [Collections.Generic.List[string]]::new(); runtime = @() }
$runtimeTool = $null
$current = @{}
$runtimePointer = Join-Path $workspace 'tools/file-retention/current.json'
if (Test-Path -LiteralPath $runtimePointer -PathType Leaf) {
    try {
        Assert-RainfallPhysicalPath $runtimePointer
        $runtime = Get-Content -LiteralPath $runtimePointer -Raw | ConvertFrom-Json
        $runtimeRoot = Join-Path $workspace 'runtime'
        if ($runtime.format -ne 1 -or ![IO.Path]::IsPathFullyQualified([string]$runtime.snapshot) -or
            !(Test-RainfallRetentionChild $runtimeRoot $runtime.snapshot) -or
            (Split-Path (Split-Path $runtime.snapshot -Parent) -Parent) -ne $runtimeRoot -or
            (Split-Path $runtime.snapshot -Leaf) -notmatch '^source-[0-9a-f]{8}$' -or
            $runtime.fingerprint -notmatch '^[0-9a-f]{64}$') { throw 'Invalid runtime retention pointer.' }
        $current = @{ CurrentSnapshot = $runtime.snapshot; CurrentBuildFingerprint = $runtime.fingerprint }
        $candidate = Join-Path $runtime.snapshot 'build/file-retention.cjs'
        Assert-RainfallPhysicalPath $candidate
        if ((Get-FileHash -LiteralPath $candidate -Algorithm SHA256).Hash -ne $runtime.sha256) {
            throw 'Runtime retention bundle hash mismatch.'
        }
        $runtimeTool = $candidate
    } catch { $receipt.errors.Add('runtime-pointer: ' + $_.Exception.Message) }
}
$node = if ($env:RAINFALL_NODE_DIR) { Join-Path ([IO.Path]::GetFullPath($env:RAINFALL_NODE_DIR, $source)) 'node.exe' }
else { Join-Path $workspace 'tools/node/node.exe' }
$scheduledNode = Get-Command node.exe -ErrorAction SilentlyContinue
if (!(Test-Path -LiteralPath $node -PathType Leaf) -and $scheduledNode) { $node = $scheduledNode.Source }

if (Test-Path -LiteralPath $workspace -PathType Container) {
    try { $receipt.browser = Invoke-RainfallBrowserArtifactRetention -Workspace $workspace -BuildCacheRoot $cache -DryRun:(!$Apply) @current }
    catch { $receipt.errors.Add('browser: ' + $_.Exception.Message) }
}
$pointerPath = Join-Path $env:LOCALAPPDATA 'RainfallStudioLauncher/verified-desktop.json'
if (Test-Path -LiteralPath $buildRoot -PathType Container) {
    try { $receipt.qa = Invoke-RainfallQaArtifactRetention -BuildRoot $buildRoot -DryRun:(!$Apply) }
    catch { $receipt.errors.Add('qa: ' + $_.Exception.Message) }
    try { $receipt.buildRuns = Invoke-RainfallBuildRunRetention -BuildRoot $buildRoot -DryRun:(!$Apply) }
    catch { $receipt.errors.Add('build-runs: ' + $_.Exception.Message) }
    if ($Apply -and (Test-Path -LiteralPath $pointerPath -PathType Leaf)) {
        try {
            $buildScript = Join-Path $source 'Build-Latest.ps1'
            Assert-RainfallPhysicalPath $buildScript
            $cleanupOutput = & (Join-Path $PSHOME 'pwsh.exe') -NoProfile -File $buildScript -BuildRoot $buildRoot -CleanupInstalled 2>&1
            if ($LASTEXITCODE -ne 0) { throw (($cleanupOutput | Out-String).Trim() ?? 'Packaged build cleanup failed.') }
            $receipt.supersededPackages = $cleanupOutput | Select-Object -Last 1
        } catch { $receipt.errors.Add('packages: ' + $_.Exception.Message) }
    } else { $receipt.supersededPackages = 'dry-run-or-no-accepted-desktop' }
}

$roots = [Collections.Generic.List[string]]::new()
if (Test-Path -LiteralPath $pointerPath -PathType Leaf) {
    try {
        Assert-RainfallPhysicalPath $pointerPath
        $pointer = Get-Content -LiteralPath $pointerPath -Raw | ConvertFrom-Json
        if ($pointer.format -ne 1 -or $pointer.validation -ne 'accepted' -or
            ![IO.Path]::IsPathFullyQualified([string]$pointer.dataRoot)) { throw 'Invalid desktop pointer.' }
        $roots.Add((Get-RainfallAbsolutePath $pointer.dataRoot))
    } catch { $receipt.errors.Add('desktop: ' + $_.Exception.Message) }
}
if (!$env:RAINFALL_WEB_DATA_ROOT) { $roots.Add((Join-Path $workspace 'data')) }
elseif (!$roots.Contains([IO.Path]::GetFullPath($env:RAINFALL_WEB_DATA_ROOT, $source))) {
    $receipt.previewDataSkipped = 'unverified-custom-data-root'
}
if ($runtimeTool -and (Test-Path -LiteralPath $runtimeTool -PathType Leaf) -and (Test-Path -LiteralPath $node -PathType Leaf)) {
    Assert-RainfallPhysicalPath $runtimeTool
    foreach ($dataRoot in $roots | Select-Object -Unique) {
        $library = Join-Path $dataRoot 'production/library.sqlite'
        if (!(Test-Path -LiteralPath $library -PathType Leaf)) { continue }
        try {
            Assert-RainfallPhysicalPath $library
            $result = & $node $runtimeTool $(if ($Apply) { '--apply' } else { '--dry-run' }) $dataRoot (Join-Path $PSHOME 'pwsh.exe')
            if ($LASTEXITCODE -ne 0) { throw 'Runtime retention tool failed.' }
            $runtimeResult = $result | ConvertFrom-Json
            $receipt.runtime += @{ root = $dataRoot; result = $runtimeResult }
            if ($runtimeResult.incomplete) { $receipt.errors.Add('runtime: partial cleanup') }
        } catch { $receipt.errors.Add('runtime: ' + $_.Exception.Message) }
    }
} else { $receipt.runtimeSkipped = 'runtime-tool-unavailable' }

$receipt.endedAt = [DateTimeOffset]::UtcNow.ToString('o')
$receipt.buildFreeAfter = Get-FreeBytes $buildRoot
$receipt.workspaceFreeAfter = Get-FreeBytes $workspace
$receipt.buildLowSpace = Test-RetentionDiskPressure $buildRoot
$receipt.workspaceLowSpace = Test-RetentionDiskPressure $workspace
$json = $receipt | ConvertTo-Json -Compress -Depth 12
if ($Apply -and (Test-Path -LiteralPath $workspace -PathType Container)) {
    $logPath = Join-Path $workspace 'retention.jsonl'
    Assert-RainfallPhysicalPath $logPath
    $stream = [IO.File]::Open($logPath, 'OpenOrCreate', 'ReadWrite', 'None')
    try {
        $lines = @()
        if ($stream.Length -lt 2MB) {
            $reader = [IO.StreamReader]::new($stream, [Text.Encoding]::UTF8, $true, 4096, $true)
            try { $lines = $reader.ReadToEnd() -split '\r?\n' } finally { $reader.Dispose() }
        }
        $cutoff = $started.AddDays(-7)
        $retained = @($lines | Where-Object {
            try { $_ -and [DateTimeOffset](($_ | ConvertFrom-Json -ErrorAction Stop).startedAt) -gt $cutoff }
            catch { $false }
        } | Select-Object -Last 511)
        $bytes = [Text.Encoding]::UTF8.GetBytes((($retained + $json) -join "`n") + "`n")
        $stream.SetLength(0)
        $stream.Write($bytes, 0, $bytes.Length)
        $stream.Flush($true)
    } finally { $stream.Dispose() }
}
Write-Output $json
if ($receipt.errors.Count) { exit 1 }
