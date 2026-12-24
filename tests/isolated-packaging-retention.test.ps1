#Requires -Version 7.0
$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
. (Join-Path $project 'scripts/Build-CacheRetention.ps1')
. (Join-Path $project 'scripts/Build-IsolatedPackagingRetention.ps1')

function Assert-True($Value, [string]$Message) {
  if (!$Value) { throw $Message }
}

function Write-FixtureFile([string]$Path, [string]$Content) {
  [void][IO.Directory]::CreateDirectory((Split-Path -Parent $Path))
  [IO.File]::WriteAllText($Path, $Content)
  (Get-FileHash -LiteralPath $Path).Hash.ToLowerInvariant()
}

function New-IsolatedPackagingFixture([string]$Root, [string]$Name) {
  $run = Join-Path $Root $Name
  $code = Join-Path $run 'code'
  $source = Join-Path $code 'sample.txt'
  $null = Write-FixtureFile $source 'Source snapshot'
  & git.exe init --quiet $code
  & git.exe -C $code add sample.txt
  & git.exe -C $code -c user.name=Fixture -c user.email=fixture@example.invalid -c commit.gpgsign=false commit --quiet -m Fixture
  if ($LASTEXITCODE -ne 0) { throw 'Could not create fixture commit' }
  $commit = & git.exe -C $code rev-parse HEAD
  $build = Join-Path $run 'build'
  $output = Join-Path $run 'deliverables'
  $basePackage = Join-Path $run 'base/update-feed/0.12.0-preview.47-55007584/RainfallStudioClient-0.12.0-preview47-full.nupkg'
  $baseHash = Write-FixtureFile $basePackage 'Base update copy'
  $null = Write-FixtureFile (Join-Path (Split-Path -Parent $basePackage) 'RELEASES') 'Base metadata'
  $null = Write-FixtureFile (Join-Path $build 'cache/downloads/chrome-win64.zip') 'Reusable cache'
  $null = Write-FixtureFile (Join-Path $build 'build.lock') ''
  [void][IO.Directory]::CreateDirectory((Join-Path $build 'runs'))
  $version = '0.12.0-preview.48'
  $id = 'rsb-12345678'
  $feed = "update-feed/$version-12345678"
  $prefix = "RainfallStudio-$version-$($commit.Substring(0, 12))-win-x64"
  $zip = "$prefix.zip"
  $setup = "$prefix-Setup.exe"
  $update = 'RainfallStudioClient-0.12.0-preview48-full.nupkg'
  $hashes = @{}
  foreach ($relative in @($zip, $setup, "$feed/$update", "$feed/RELEASES")) {
    $name = Split-Path -Leaf $relative
    $path = Join-Path $output $relative
    $hashes[$name] = Write-FixtureFile $path "Verified fixture $name"
    $null = Write-FixtureFile "$path.sha256" "$($hashes[$name])  $name"
  }
  $receipt = Join-Path $build "records/$id.json"
  $proof = Join-Path $run 'acceptance.json'
  $null = Write-FixtureFile $receipt (@{
    kind = 'rainfall-studio-verified-build'; id = $id; lane = 'local'; sourceCommit = $commit; outputDirectory = $output
    archiveName = $zip; sha256 = $hashes[$zip]; installerName = $setup; installerSha256 = $hashes[$setup]; installerVerifiedFiles = 1
    updateFeedDirectory = $feed; updatePackageName = $update; updatePackageSha256 = $hashes[$update]; updateReleasesSha256 = $hashes.RELEASES
  } | ConvertTo-Json)
  $null = Write-FixtureFile (Join-Path $run 'inputs.json') (@{
    workspaceRoot = $run; isolatedCommit = $commit; buildRoot = $build; output = $output; baseSha256 = $baseHash
  } | ConvertTo-Json)
  $null = Write-FixtureFile $proof (@{
    buildExitCode = 0; scratchRemovedAutomatically = $true; sourceCommit = $commit; record = $receipt
    run = @{ id = $id; path = Join-Path $build "runs/$id" }
  } | ConvertTo-Json)
  [pscustomobject]@{ root = $run; code = $code; build = $build; base = $basePackage; proof = $proof; receipt = $receipt;
    setup = Join-Path $output $setup; output = $output }
}

$fixtureRoot = Join-Path ([IO.Path]::GetTempPath()) ('rainfall-isolated-packaging-test-' + [guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($fixtureRoot)
try {
  $root = Join-Path $fixtureRoot 'isolated'
  $clean = New-IsolatedPackagingFixture $root 'run-completed'
  $active = New-IsolatedPackagingFixture $root 'run-active'
  $protected = New-IsolatedPackagingFixture $root 'run-rollback'
  $locked = New-IsolatedPackagingFixture $root 'run-locked'
  $corrupt = New-IsolatedPackagingFixture $root 'run-bad-installer'
  $dirty = New-IsolatedPackagingFixture $root 'run-edited'
  $unknown = New-IsolatedPackagingFixture $root 'run-no-evidence'
  $kept = New-IsolatedPackagingFixture $root 'run-kept'
  $linked = New-IsolatedPackagingFixture $root 'run-linked'
  (Get-Item -LiteralPath (Join-Path $clean.code 'sample.txt')).IsReadOnly = $true
  (Get-Item -LiteralPath (Join-Path $clean.build 'cache/downloads/chrome-win64.zip')).IsReadOnly = $true
  $nestedCache = Join-Path $clean.build 'cache/npm/_cacache/data/blob'
  $null = Write-FixtureFile $nestedCache 'Nested cache contents'
  (Get-Item -LiteralPath $nestedCache).IsReadOnly = $true
  $outside = Join-Path $fixtureRoot 'outside'
  $sentinel = Join-Path $outside 'keep.txt'
  $null = Write-FixtureFile $sentinel 'Protected outside the run'
  $junction = Join-Path $linked.code 'unmanaged'
  $null = New-Item -ItemType Junction -Path $junction -Target $outside
  $null = Write-FixtureFile $corrupt.setup 'Tampered'
  $null = Write-FixtureFile (Join-Path $dirty.code 'new.txt') 'Uncommitted'
  $untouched = Join-Path $dirty.build 'cache/user-copy.txt'
  $null = Write-FixtureFile $untouched 'Other data'
  [IO.File]::Delete($unknown.proof)
  $archiveProofHash = (Get-FileHash -LiteralPath $clean.proof).Hash
  $policy = [pscustomobject]@{ Paths = @($protected.base); Processes = @(); Commits = @() }
  $launcher = Join-Path $fixtureRoot 'launcher'
  Assert-True (!(Get-RainfallIsolatedPackagingSettings $launcher)) 'An unconfigured computer has a cleanup root'
  $null = Write-FixtureFile (Join-Path $launcher 'isolated-packaging-root.json') (@{
    format = 1; root = $root; keepRuns = @('run-kept')
  } | ConvertTo-Json)
  $settings = Get-RainfallIsolatedPackagingSettings $launcher
  Assert-True ($settings.Root -eq $root -and $settings.KeptPaths[0] -eq $kept.root) 'Cleanup settings were not used'
  $lock = Open-RainfallBuildLock $locked.build
  try {
    $report = Invoke-RainfallIsolatedPackagingRetention $settings.Root (@($active.code) + $settings.KeptPaths) $policy -WarningAction SilentlyContinue
  } finally { $lock.Dispose() }
  Assert-True ($report.bytes -gt 0 -and $report.directories -eq 6 -and $report.errors -eq 2) 'Unexpected cleanup totals'
  Assert-True (!(Test-Path -LiteralPath $clean.code) -and !(Test-Path -LiteralPath $clean.base) -and
    !(Test-Path -LiteralPath (Join-Path $clean.build 'cache'))) 'Verified preparation copies remain'
  Assert-True (Test-Path -LiteralPath $clean.receipt) 'Build receipt was removed'
  Assert-True ((Get-FileHash -LiteralPath $clean.proof).Hash -ceq $archiveProofHash) 'Acceptance record was modified'
  Assert-True (@(Get-ChildItem -LiteralPath $clean.output -Recurse -File).Count -eq 8) 'Release files or sidecars were removed'
  foreach ($keep in @($active, $protected, $locked, $corrupt, $unknown, $kept)) {
    Assert-True (Test-Path -LiteralPath $keep.base) "Base copy was removed from $($keep.root)"
  }
  Assert-True (Test-Path -LiteralPath (Join-Path $dirty.code 'new.txt')) 'Uncommitted source was removed'
  Assert-True (Test-Path -LiteralPath $untouched) 'Unknown cache file was removed'
  Assert-True ((Test-Path -LiteralPath $linked.code) -and (Test-Path -LiteralPath $sentinel)) 'A junction or its target was removed'
  Assert-True (!(Test-Path -LiteralPath (Join-Path $dirty.build 'cache/downloads/chrome-win64.zip'))) 'Verified tool download was retained'
  [IO.Directory]::Delete($junction)
  'Isolated packaging retention tests passed.'
} finally {
  Assert-RainfallPhysicalPath $fixtureRoot
  $fixture = Get-RainfallArtifactChild ([IO.Path]::GetTempPath()) $fixtureRoot
  Remove-Item -LiteralPath $fixture.FullName -Recurse -Force
}
