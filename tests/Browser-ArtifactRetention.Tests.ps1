#Requires -Version 7.0
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '../scripts/Browser-ArtifactRetention.ps1')

function Assert-True([bool]$Condition, [string]$Message) {
    if (!$Condition) { throw $Message }
}

$fixture = Join-Path ([IO.Path]::GetTempPath()) ('rainfall-browser-retention-test-' + [guid]::NewGuid().ToString('N'))
$workspace = Join-Path $fixture 'preview'
$runtime = Join-Path $workspace 'runtime/win32-x64-24.14.0-0123456789abcdef'
$retiredRuntime = Join-Path $workspace 'runtime/win32-x64-24.13.0-fedcba9876543210'
$media = Join-Path $workspace 'tools/media'
$cache = Join-Path $fixture 'build/browser-preview-builds'
$now = [DateTimeOffset]::Parse('2026-12-03T08:00:00+08:00')
$old = $now.AddDays(-9).UtcDateTime
$recent = $now.AddDays(-1).UtcDateTime
try {
    Assert-True ((Get-RainfallBeijingRetentionDay ([DateTimeOffset]::Parse('2026-12-02T15:59:59Z'))) -eq '2026-12-02') 'Beijing day changed before midnight.'
    Assert-True ((Get-RainfallBeijingRetentionDay ([DateTimeOffset]::Parse('2026-12-02T16:00:00Z'))) -eq '2026-12-03') 'Beijing midnight was missed.'
    New-Item -ItemType Directory -Path $runtime,$media,$cache,(Join-Path $retiredRuntime 'node_modules/electron/dist') -Force | Out-Null
    Set-Content -LiteralPath (Join-Path $retiredRuntime '.dependencies-ready') -Value ('fedcba9876543210' + ('f' * 48))
    Set-Content -LiteralPath (Join-Path $retiredRuntime '.prepare.lock') -Value ''
    Set-Content -LiteralPath (Join-Path $retiredRuntime 'node_modules/electron/dist/electron.exe') -Value 'old'
    (Get-Item -LiteralPath $retiredRuntime).CreationTimeUtc = $old
    (Get-Item -LiteralPath $retiredRuntime).LastWriteTimeUtc = $old
    Set-Content -LiteralPath (Join-Path $media 'ffmpeg.exe') -Value 'keep'
    foreach ($name in @('source-11111111','source-22222222','source-33333333','source-44444444','source-55555555','source-66666666','source-77777777','source-88888888')) {
        $folder = Join-Path $runtime $name
        New-Item -ItemType Directory -Path (Join-Path $folder 'src'),(Join-Path $folder 'tools') -Force | Out-Null
        Set-Content -LiteralPath (Join-Path $folder 'package.json') -Value '{}'
        New-Item -ItemType Junction -Path (Join-Path $folder 'tools/media') -Target $media | Out-Null
        (Get-Item -LiteralPath $folder).CreationTimeUtc = if ($name -eq 'source-55555555') { $recent } else { $old }
    }
    Set-Content -LiteralPath (Join-Path $runtime 'source-44444444/unexpected.txt') -Value 'unknown'
    $marked = Join-Path $runtime 'source-66666666'
    New-RainfallBrowserSnapshotMarker -Snapshot $marked -Now ([DateTimeOffset]$old)
    (Get-Item -LiteralPath (Join-Path $marked '.rainfall-source-owner.json')).LastWriteTimeUtc = $old
    Set-Content -LiteralPath (Join-Path $marked 'qa-results.txt') -Value 'owned QA output'
    $malformed = Join-Path $runtime 'source-77777777'
    Set-Content -LiteralPath (Join-Path $malformed '.rainfall-source-owner.json') -Value '{"kind":"rainfall-browser-source-snapshot","format":1,"snapshotId":"source-00000000"}'
    Set-Content -LiteralPath (Join-Path $malformed 'qa-results.txt') -Value 'unknown'
    $linked = Join-Path $runtime 'source-88888888'
    New-RainfallBrowserSnapshotMarker -Snapshot $linked -Now ([DateTimeOffset]$old)
    (Get-Item -LiteralPath (Join-Path $linked '.rainfall-source-owner.json')).LastWriteTimeUtc = $old
    New-Item -ItemType Directory -Path (Join-Path $linked 'output') | Out-Null
    New-Item -ItemType Junction -Path (Join-Path $linked 'output/external') -Target $media | Out-Null
    $temp = Join-Path $workspace 'temp'
    foreach ($name in @('rainfall-fanqie-download-ABC123','playwright-artifacts-DEF456','playwright-artifacts-FRESH1','other-app-ABC123')) {
        $folder = Join-Path $temp $name
        New-Item -ItemType Directory -Path $folder -Force | Out-Null
        Set-Content -LiteralPath (Join-Path $folder 'file.txt') -Value 'tmp'
        (Get-Item -LiteralPath (Join-Path $folder 'file.txt')).LastWriteTimeUtc = $old
        (Get-Item -LiteralPath $folder).LastWriteTimeUtc = $old
    }
    $freshNested = Join-Path $temp 'playwright-artifacts-FRESH1/recent-empty'
    New-Item -ItemType Directory -Path $freshNested | Out-Null
    (Get-Item -LiteralPath $freshNested).LastWriteTimeUtc = $recent
    (Get-Item -LiteralPath (Join-Path $temp 'playwright-artifacts-FRESH1')).LastWriteTimeUtc = $old
    foreach ($name in @('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa','bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb')) {
        $folder = Join-Path $cache $name
        New-Item -ItemType Directory -Path (Join-Path $folder 'build/ui/assets') -Force | Out-Null
        Set-Content -LiteralPath (Join-Path $folder '.build-ready') -Value $name
        Set-Content -LiteralPath (Join-Path $folder 'build/main.cjs') -Value 'build'
        (Get-Item -LiteralPath $folder).CreationTimeUtc = $old
    }

    # The test clock is in the past, so set content writes to the simulated clock as well.
    foreach ($tree in @($runtime, $retiredRuntime, $cache)) {
        foreach ($item in Get-ChildItem -LiteralPath $tree -Recurse -Force) {
            if (!($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { $item.LastWriteTimeUtc = $old }
        }
        (Get-Item -LiteralPath $tree).LastWriteTimeUtc = $old
    }
    $npmCache = Join-Path $workspace 'cache/npm/_cacache'
    $unknownCache = Join-Path $workspace ('cache/electron/' + ('c' * 64))
    New-Item -ItemType Directory -Path (Join-Path $npmCache 'content-v2'),(Join-Path $npmCache 'index-v5'),$unknownCache -Force | Out-Null
    Set-Content -LiteralPath (Join-Path $npmCache 'content-v2/content.bin') -Value 'safe cache fixture'
    Set-Content -LiteralPath (Join-Path $unknownCache 'unrelated.bin') -Value 'unknown ownership'
    $lease = Open-RainfallBrowserWorkspaceLease -Workspace $workspace
    try {
        Sync-RainfallBrowserCacheOwnership -Workspace $workspace
        $busy = Invoke-RainfallBrowserArtifactRetention -Workspace $workspace -BuildCacheRoot $cache -Now $now -ProcessCommandLines @()
        Assert-True $busy.busy 'A producer workspace lease did not block retention.'
    } finally { $lease.Dispose() }
    foreach ($item in Get-ChildItem -LiteralPath $npmCache,$unknownCache -Recurse -Force) {
        $item.LastWriteTimeUtc = $now.UtcDateTime.AddDays(-7)
    }
    (Get-Item -LiteralPath $npmCache).LastWriteTimeUtc = $now.UtcDateTime.AddDays(-7)
    $dry = Invoke-RainfallBrowserArtifactRetention -Workspace $workspace -BuildCacheRoot $cache -Now $now -ProcessCommandLines @() -DryRun
    Assert-True ($dry.eligible -gt 0 -and $dry.bytesRemoved -eq 0) 'Offline dry run did not report eligible artifacts without deleting.'
    Assert-True (Test-Path -LiteralPath $npmCache) 'Dry run removed a cache.'

    $report = Invoke-RainfallBrowserArtifactRetention -Workspace $workspace -CurrentSnapshot (Join-Path $runtime 'source-22222222') -BuildCacheRoot $cache -CurrentBuildFingerprint ('a' * 64) -Now $now -ProcessCommandLines @((Join-Path $runtime 'source-33333333'))
    Assert-True ($report.snapshotsRemoved -eq 2) 'Expired owned snapshots should be deleted, including marked QA output.'
    Assert-True ($report.dependenciesRemoved -eq 1) 'An empty retired dependency version was not deleted.'
    Assert-True (!(Test-Path -LiteralPath $retiredRuntime)) 'Retired dependency version remains.'
    Assert-True (!(Test-Path -LiteralPath (Join-Path $runtime 'source-11111111'))) 'Expired unused snapshot remains.'
    Assert-True (Test-Path -LiteralPath (Join-Path $runtime 'source-22222222')) 'Current snapshot was deleted.'
    Assert-True (Test-Path -LiteralPath (Join-Path $runtime 'source-33333333')) 'Live process snapshot was deleted.'
    Assert-True (Test-Path -LiteralPath (Join-Path $runtime 'source-44444444')) 'Snapshot with an unknown marker should be retained.'
    Assert-True (Test-Path -LiteralPath (Join-Path $runtime 'source-55555555')) 'Fresh snapshot was deleted.'
    Assert-True (!(Test-Path -LiteralPath $marked)) 'Marked snapshot with extra regular QA output remains.'
    Assert-True (Test-Path -LiteralPath $malformed) 'Malformed ownership marker was accepted.'
    Assert-True (Test-Path -LiteralPath $linked) 'Marked snapshot with an unexpected junction was deleted.'
    Assert-True (Test-Path -LiteralPath (Join-Path $media 'ffmpeg.exe')) 'Shared media junction target was deleted.'
    Assert-True ($report.tempRemoved -eq 2) 'Owned old temp directories were not cleaned.'
    Assert-True (Test-Path -LiteralPath (Join-Path $temp 'playwright-artifacts-FRESH1')) 'Temp directory with recent nested activity was deleted.'
    Assert-True (Test-Path -LiteralPath (Join-Path $temp 'other-app-ABC123')) 'Unknown temp directory was deleted.'
    Assert-True ($report.downloadCachesRemoved -eq 1 -and $report.bytesRemoved -gt 0) 'Owned download cache at the seven-day boundary was not cleaned.'
    Assert-True (Test-Path -LiteralPath $unknownCache) 'Unowned download cache was deleted.'
    Assert-True ($report.buildCachesRemoved -eq 1) 'Old noncurrent build cache was not deleted.'
    Assert-True (Test-Path -LiteralPath (Join-Path $cache ('a' * 64))) 'Current build cache was deleted.'
    Write-Output 'Browser artifact retention fixture passed.'
} finally {
    $resolved = [IO.Path]::GetFullPath($fixture)
    $temporary = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
    if (!$resolved.StartsWith($temporary, [StringComparison]::OrdinalIgnoreCase) -or
        (Split-Path $resolved -Leaf) -cnotmatch '^rainfall-browser-retention-test-[0-9a-f]{32}$') { throw 'Unexpected fixture path' }
    Remove-Item -LiteralPath $resolved -Recurse -Force -ErrorAction SilentlyContinue
}
