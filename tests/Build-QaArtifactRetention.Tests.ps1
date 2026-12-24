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

  $history = New-TestDirectory $testRoot 'historic-qa'
  $payload = New-TestDirectory $history 'packages'
  $account = New-TestDirectory $history 'private-profile'
  $proof = Join-Path $history 'proof.json'
  Set-Content -LiteralPath $proof -Value '{"fixture":true}'
  Set-Content -LiteralPath (Join-Path $payload 'trial.nupkg') -Value 'temporary package'
  Set-Content -LiteralPath (Join-Path $account 'Cookies') -Value 'account data'
  $digest = (Get-FileHash -LiteralPath $proof).Hash.ToLowerInvariant()
  $null = Register-RainfallHistoricalQaArtifact -BuildRoot $testRoot -RelativePath 'historic-qa/packages' `
    -Evidence 'historic-qa/proof.json' -EvidenceSha256 $digest -Protection $protected
  $blocked = $false
  try {
    $null = Register-RainfallHistoricalQaArtifact -BuildRoot $testRoot -RelativePath 'historic-qa/private-profile' `
      -Evidence 'historic-qa/proof.json' -EvidenceSha256 $digest -Protection $protected
  } catch { $blocked = $true }
  Assert-Equal $blocked $true 'account directory could not be registered'
  $null = Invoke-RainfallQaArtifactRetention -BuildRoot $testRoot -Now ([datetime]::UtcNow) -Protection $protected
  Assert-Equal (Test-Path -LiteralPath $payload) $true 'new historical registration gets a seven-day retention window'
  $oldTime = [datetime]::UtcNow.AddDays(-8)
  [IO.Directory]::SetCreationTimeUtc($payload, $oldTime)
  [IO.File]::SetLastWriteTimeUtc((Join-Path $payload 'result.txt'), $oldTime)
  $packageFile = Join-Path $payload 'trial.nupkg'
  [IO.File]::SetLastWriteTimeUtc($packageFile, $oldTime)
  $blockedPaths = [pscustomobject]@{ Paths = @($payload); Processes = @() }
  $report = Invoke-RainfallQaArtifactRetention -BuildRoot $testRoot -Protection $blockedPaths -ReviewedHistoricalPaths 'historic-qa/packages'
  Assert-Equal $report.Removed 0 'reviewed cleanup respects active path protection'
  Set-Content -LiteralPath $packageFile -Value 'new activity'
  $report = Invoke-RainfallQaArtifactRetention -BuildRoot $testRoot -Protection $protected -ReviewedHistoricalPaths 'historic-qa/packages'
  Assert-Equal $report.Removed 0 'reviewed cleanup respects recent payload writes'
  [IO.File]::SetLastWriteTimeUtc($packageFile, $oldTime)
  Set-Content -LiteralPath $proof -Value '{"fixture":false}'
  $invalidProof = $false
  try {
    $null = Invoke-RainfallQaArtifactRetention -BuildRoot $testRoot -Protection $protected -ReviewedHistoricalPaths 'historic-qa/packages'
  } catch { $invalidProof = $_.Exception.Message -like 'Reviewed historical payload lacks verified registration:*' }
  Assert-Equal $invalidProof $true 'reviewed cleanup rejects changed proof'
  Assert-Equal (Test-Path -LiteralPath $payload) $true 'changed proof blocked historical cleanup'
  Set-Content -LiteralPath $proof -Value '{"fixture":true}'
  $report = Invoke-RainfallQaArtifactRetention -BuildRoot $testRoot -Protection $protected -ReviewedHistoricalPaths 'historic-qa/packages'
  Assert-Equal $report.Removed 1 'reviewed cleanup removed only the selected historical payload'
  Assert-Equal (Test-Path -LiteralPath $payload) $false 'expired verified nested package cleared'
  Assert-Equal (Test-Path -LiteralPath $proof) $true 'historical proof retained'
  Assert-Equal (Test-Path -LiteralPath $account) $true 'account sibling retained'

  $retained = Join-Path $testRoot 'retained-package.nupkg'
  [IO.File]::WriteAllBytes($retained, [byte[]]::new(1MB))
  $logical = 0L
  $markerBytes = 0L
  foreach ($name in 'qa-link-a', 'qa-link-b') {
    $linked = Join-Path $testRoot $name
    $null = New-Item -ItemType Directory -Path $linked
    $null = New-Item -ItemType HardLink -Path (Join-Path $linked 'package.nupkg') -Target $retained
    $marker = New-RainfallQaArtifactMarker -BuildRoot $testRoot -Directory $linked
    $markerBytes += (Get-Item -LiteralPath $marker).Length
    $logical += (Get-Item -LiteralPath (Join-Path $linked 'package.nupkg')).Length
  }
  $keepOther = [pscustomobject]@{ Paths = @($fresh); Processes = @() }
  $report = Invoke-RainfallQaArtifactRetention -BuildRoot $testRoot -Now $past -Protection $keepOther
  Assert-Equal $report.Removed 2 'two linked payload directories removed'
  Assert-Equal $report.space.logicalBytesRemoved ($logical + $markerBytes) 'all deleted names counted logically'
  Assert-Equal $report.space.uniqueFileBytesRemoved (1MB + $markerBytes) 'same NTFS file ID counted once across directories'
  Assert-Equal $report.space.filesWithoutIdentity 0 'all files have NTFS identities'
  Assert-Equal (Test-Path -LiteralPath $retained) $true 'external hard link still exists'
  Assert-Equal ($null -ne $report.space.diskFreeDeltaBytes) $true 'volume delta measured independently'
  Assert-Equal $report.space.diskFreeDeltaBytes ($report.space.diskFreeAfterBytes - $report.space.diskFreeBeforeBytes) 'volume delta equals observed change'

  Write-Output 'PASS: marked and historical ownership, proof validation, active paths, account safety and age'
} finally {
  $resolved = [IO.Path]::GetFullPath($testRoot)
  $temporary = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
  if (!$resolved.StartsWith($temporary, [StringComparison]::OrdinalIgnoreCase) -or
      (Split-Path $resolved -Leaf) -notmatch '^rainfall-qa-retention-tests-[0-9a-f]{32}$') {
    throw "Refusing test cleanup outside expected temp root: $resolved"
  }
  Remove-Item -LiteralPath $resolved -Recurse -Force
}
