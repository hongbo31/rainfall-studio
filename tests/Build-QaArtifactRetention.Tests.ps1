#Requires -Version 7.0
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '../scripts/Build-QaArtifactRetention.ps1')

function Assert-Equal($Actual, $Expected, [string]$Label) {
  if ($Actual -ne $Expected) { throw "$Label expected '$Expected', got '$Actual'" }
}
function New-TestDirectory([string]$Root, [string]$Name) {
  $directory = Join-Path $Root $Name
  New-Item -ItemType Directory -Path $directory -Force | Out-Null
  Set-Content -LiteralPath (Join-Path $directory 'result.txt') -Value 'synthetic QA output'
  $directory
}
$testRoot = Join-Path ([IO.Path]::GetTempPath()) ('rainfall-qa-retention-tests-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $testRoot | Out-Null
$protected = [pscustomobject]@{ Paths = @(); Processes = @() }
$past = [datetime]::UtcNow.AddDays(8)
try {
  $old = New-TestDirectory $testRoot 'qa-old'
  New-RainfallQaArtifactMarker -BuildRoot $testRoot -Directory $old | Out-Null
  $report = Invoke-RainfallQaArtifactRetention -BuildRoot $testRoot -Now $past -Protection $protected
  Assert-Equal $report.Removed 1 'old marked directory removed'
  Assert-Equal (Test-Path -LiteralPath $old) $false 'old marked directory gone'

  $fresh = New-TestDirectory $testRoot 'qa-fresh'
  New-RainfallQaArtifactMarker -BuildRoot $testRoot -Directory $fresh | Out-Null
  $report = Invoke-RainfallQaArtifactRetention -BuildRoot $testRoot -Now ([datetime]::UtcNow) -Protection $protected
  Assert-Equal $report.Removed 0 'fresh directory retained'
  Assert-Equal (Test-Path -LiteralPath $fresh) $true 'fresh directory exists'

  $unmarked = New-TestDirectory $testRoot 'qa-unmarked'
  $tampered = New-TestDirectory $testRoot 'qa-tampered'
  New-RainfallQaArtifactMarker -BuildRoot $testRoot -Directory $tampered | Out-Null
  $marker = Join-Path $tampered '.rainfall-qa-artifact.json'
  $json = Get-Content -LiteralPath $marker -Raw | ConvertFrom-Json
  $json.directory = $unmarked
  $json | ConvertTo-Json | Set-Content -LiteralPath $marker
  $report = Invoke-RainfallQaArtifactRetention -BuildRoot $testRoot -Now $past -Protection $protected
  Assert-Equal (Test-Path -LiteralPath $unmarked) $true 'unmarked directory retained'
  Assert-Equal (Test-Path -LiteralPath $tampered) $true 'tampered marker retained'

  foreach ($name in @('out', 'verification', 'release-preview18', 'data')) {
    $reserved = New-TestDirectory $testRoot $name
    $rejected = $false
    try { New-RainfallQaArtifactMarker -BuildRoot $testRoot -Directory $reserved | Out-Null }
    catch { $rejected = $true }
    Assert-Equal $rejected $true "$name marker rejected"
  }

  $active = New-TestDirectory $testRoot 'qa-active'
  New-RainfallQaArtifactMarker -BuildRoot $testRoot -Directory $active | Out-Null
  $activeProtection = [pscustomobject]@{ Paths = @(); Processes = @([pscustomobject]@{ExecutablePath = $active; CommandLine = ''}) }
  $report = Invoke-RainfallQaArtifactRetention -BuildRoot $testRoot -Now $past -Protection $activeProtection
  Assert-Equal (Test-Path -LiteralPath $active) $true 'active process directory retained'

  $installed = New-TestDirectory $testRoot 'qa-installed'
  New-RainfallQaArtifactMarker -BuildRoot $testRoot -Directory $installed | Out-Null
  $installedProtection = [pscustomobject]@{ Paths = @($installed); Processes = @() }
  $report = Invoke-RainfallQaArtifactRetention -BuildRoot $testRoot -Now $past -Protection $installedProtection
  Assert-Equal (Test-Path -LiteralPath $installed) $true 'protected install directory retained'

  $nested = New-TestDirectory $testRoot 'qa-nested-fresh'
  New-RainfallQaArtifactMarker -BuildRoot $testRoot -Directory $nested | Out-Null
  $sub = Join-Path $nested 'sub'
  New-Item -ItemType Directory -Path $sub | Out-Null
  $file = Join-Path $sub 'late.txt'
  Set-Content -LiteralPath $file -Value 'late result'
  $future = [datetime]::UtcNow.AddDays(8)
  [IO.File]::SetLastWriteTimeUtc($file, $future.AddDays(-1))
  $report = Invoke-RainfallQaArtifactRetention -BuildRoot $testRoot -Now $future -Protection $protected
  Assert-Equal (Test-Path -LiteralPath $nested) $true 'recent nested output retained'

  $checkout = New-TestDirectory $testRoot 'qa-accidental-checkout'
  New-RainfallQaArtifactMarker -BuildRoot $testRoot -Directory $checkout | Out-Null
  [void][IO.Directory]::CreateDirectory((Join-Path $checkout '.git'))
  $report = Invoke-RainfallQaArtifactRetention -BuildRoot $testRoot -Now $past -Protection $protected
  Assert-Equal (Test-Path -LiteralPath $checkout) $true 'standalone Git checkout retained'

  $performance = Join-Path $testRoot 'performance-fixtures'
  $previous = $env:RAINFALL_PERF_FIXTURE_ROOT
  $env:RAINFALL_PERF_FIXTURE_ROOT = $performance
  Push-Location -LiteralPath (Join-Path $PSScriptRoot '..')
  try {
    $generated = & node --input-type=module -e 'import { createPerformanceFixture } from "./scripts/performance/fixture-location.mjs"; console.log(createPerformanceFixture("rainfall-perf-fixture-"));'
    if ($LASTEXITCODE -ne 0) { throw 'Synthetic QA producer did not start' }
  } finally {
    Pop-Location
    $env:RAINFALL_PERF_FIXTURE_ROOT = $previous
  }
  $marker = Read-RainfallQaArtifactMarker (Get-Item -LiteralPath $generated)
  Assert-Equal ($marker.OwnerPid -gt 0) $true 'producer marker has its owner PID'
  $unknown = New-TestDirectory $performance 'rainfall-perf-fixture-UNKNOW'
  $report = Invoke-RainfallQaArtifactRetention -BuildRoot $testRoot -Now $past -Protection $protected -DryRun
  Assert-Equal ($generated -in $report.EligiblePaths) $true 'registered synthetic QA fixture is eligible after owner exited'
  Assert-Equal ($unknown -in $report.EligiblePaths) $false 'unregistered synthetic fixture retained'
  Assert-Equal (Test-Path -LiteralPath $generated) $true 'synthetic QA dry run preserved fixture'

  $runs = Join-Path $testRoot 'runs'
  $records = Join-Path $testRoot 'records'
  New-Item -ItemType Directory -Path $runs,$records | Out-Null
  $ownerProcess = Get-Process -Id $PID
  $unowned = New-TestDirectory $runs 'rsb-11111111'
  $abandoned = New-TestDirectory $runs 'rsb-22222222'
  $completed = New-TestDirectory $runs 'rsb-33333333'
  $installer = New-TestDirectory $runs 'rsb-44444444'
  $live = New-TestDirectory $runs 'rsb-55555555'
  $completeZip = New-TestDirectory $runs 'rsb-66666666'
  foreach ($directory in @($abandoned,$completed,$installer,$live,$completeZip)) {
    @{
      id = Split-Path $directory -Leaf
      kind = 'rainfall-studio-build-run'
      pid = $PID
      processStartTicks = if ($directory -eq $live) { $ownerProcess.StartTime.ToUniversalTime().Ticks } else { 1 }
    } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $directory 'rainfall-build-run.json')
  }
  Set-Content -LiteralPath (Join-Path $abandoned 'package.zip') -Value 'partial zip without a directory'
  Set-Content -LiteralPath (Join-Path $records 'rsb-33333333.json') -Value '{}'
  Set-Content -LiteralPath (Join-Path $installer 'RainfallStudio-fixture-Setup.exe') -Value 'potential installer'
  $zip = [IO.Compression.ZipFile]::Open((Join-Path $completeZip 'package.zip'), 'Create')
  try { [void]$zip.CreateEntry('any-content.txt') }
  finally { $zip.Dispose() }
  $archiveTime = [datetime]::UtcNow
  (Get-Item -LiteralPath (Join-Path $abandoned 'package.zip')).LastWriteTimeUtc = $archiveTime
  $before = Invoke-RainfallBuildRunRetention -BuildRoot $testRoot -Now ($archiveTime.AddDays(7).AddSeconds(-1)) -Protection $protected -DryRun
  Assert-Equal $before.Eligible 0 'one second before expiry'
  $dry = Invoke-RainfallBuildRunRetention -BuildRoot $testRoot -Now ($archiveTime.AddDays(7)) -Protection $protected -DryRun
  Assert-Equal $dry.Eligible 1 'only unrecorded invalid ZIP is eligible at expiry'
  Assert-Equal $dry.BytesRemoved 0 'dry run writes no deletions'
  Assert-Equal $dry.EligiblePaths[0] $abandoned 'dry run identifies the specific directory'
  Assert-Equal (Test-Path -LiteralPath $abandoned) $true 'abandoned path survives dry run'
  $applied = Invoke-RainfallBuildRunRetention -BuildRoot $testRoot -Now ($archiveTime.AddDays(8)) -Protection $protected
  Assert-Equal $applied.Removed 1 'only expired abandoned run removed'
  foreach ($keep in @($unowned,$completed,$installer,$live,$completeZip)) {
    Assert-Equal (Test-Path -LiteralPath $keep) $true "protected build run $keep"
  }

  Write-Output 'PASS: marked old, fresh, unmarked, tampered, reserved, process, install, nested freshness'
} finally {
  $resolved = [IO.Path]::GetFullPath($testRoot)
  $temporary = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
  if (!$resolved.StartsWith($temporary, [StringComparison]::OrdinalIgnoreCase) -or
      (Split-Path $resolved -Leaf) -notmatch '^rainfall-qa-retention-tests-[0-9a-f]{32}$') {
    throw "Refusing test cleanup outside expected temp root: $resolved"
  }
  Remove-Item -LiteralPath $resolved -Recurse -Force
}
