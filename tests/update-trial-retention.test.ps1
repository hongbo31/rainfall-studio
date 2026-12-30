#Requires -Version 7.0
param([Parameter(Mandatory)][string]$WorkspaceRoot)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '../scripts/Build-CacheRetention.ps1')
$root = Join-Path (Get-RainfallAbsolutePath $WorkspaceRoot) ('update-retention-' + [guid]::NewGuid().ToString('N'))
$null = [IO.Directory]::CreateDirectory($root)
$empty = [pscustomobject]@{ Paths = @(); Processes = @(); Commits = @() }
function Get-RainfallArtifactProtection { $empty }
function Check($Condition, $Message) { if (!$Condition) { throw $Message } }
function New-TestTrial([string]$Suffix) {
  $trial = Join-Path $root "RainfallTrialQA-5758-auto-$Suffix"
  $app = Join-Path $trial 'app-0.12.0-preview58'
  [void][IO.Directory]::CreateDirectory((Join-Path $app 'resources/app/build'))
  [void][IO.Directory]::CreateDirectory((Join-Path $trial 'data'))
  Set-Content -LiteralPath (Join-Path $trial 'data/library.sqlite') -Value 'synthetic data'
  Set-Content -LiteralPath (Join-Path $trial 'trial-qa.marker') -Value 'Isolated Rainfall upgrade QA'
  $files = foreach ($name in 'RainfallStudio.exe','resources/app/build/main.cjs') {
    $path = Join-Path $app $name
    Set-Content -LiteralPath $path -Value 'fixture'
    @{ path = $name; sha256 = (Get-FileHash -LiteralPath $path).Hash }
  }
  @{ format = 1; kind = 'windows-x64-portable'; version = '0.12.0-preview.58'; files = $files
    credentialsIncluded = $false; loginIncluded = $false; sourceCommit = 'a' * 40; sourceCommitIsExact = $true
  } | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $app 'portable-manifest.json')
  $app
}
try {
  $old = New-TestTrial 'ab1234'
  $dir = Split-Path -Parent $old
  $now = [datetime]::UtcNow.AddHours(2)
  $r = Invoke-RainfallUpdateTrialRetention $root $empty -Now $now
  Check ($r.removed -eq 0) 'Missing release proof must block cleanup.'
  function Get-RainfallCompletedUpdateRelease {
    [pscustomobject]@{ Series = '0.12.0'; Preview = 58; Completed = [datetime]::UtcNow.AddMinutes(1) }
  }
  $r = Invoke-RainfallUpdateTrialRetention $root $empty
  Check (!$r.removed) 'Active testing window must be preserved.'
  $protected = [pscustomobject]@{ Paths = @($old); Processes = @() }
  $r = Invoke-RainfallUpdateTrialRetention $root $protected -Now $now
  Check (!$r.removed) 'Protected delivery or rollback must be preserved.'
  $active = [pscustomobject]@{ Paths = @(); Processes = @([pscustomobject]@{CommandLine = "test --root=$dir"; ExecutablePath = ''}) }
  $r = Invoke-RainfallUpdateTrialRetention $root $active -Now $now
  Check (!$r.removed) 'Active updater must be preserved.'
  $pending = New-TestTrial 'bac432'
  $pendingRoot = Join-Path $root 'RainfallTrialQA-5859-auto-bac432'
  [IO.Directory]::Move((Split-Path $pending), $pendingRoot)
  $cache = Join-Path $dir 'packages'
  [void][IO.Directory]::CreateDirectory($cache)
  $pkg = Join-Path $cache 'RainfallStudioClient-0.12.0-preview58-full.nupkg'
  $zip = [IO.Compression.ZipFile]::Open($pkg, 'Create')
  try {
    $writer = [IO.StreamWriter]::new($zip.CreateEntry('RainfallStudioClient.nuspec').Open())
    try { $writer.Write('<package><metadata><id>RainfallStudioClient</id><version>0.12.0-preview58</version></metadata></package>') }
    finally { $writer.Dispose() }
  } finally { $zip.Dispose() }
  $invalid = Join-Path $cache 'RainfallStudioClient-0.12.0-preview57-full.nupkg'
  Set-Content -LiteralPath $invalid -Value 'interrupted'
  Check (Test-RainfallQaReservedName (Split-Path $dir -Leaf)) 'Generic QA sweep must never own a whole trial.'
  $other = New-TestTrial 'bad123'
  Set-Content -LiteralPath (Join-Path $other 'library.sqlite') -Value 'unexpected'
  $tampered = New-TestTrial '123abc'
  Add-Content -LiteralPath (Join-Path $tampered 'RainfallStudio.exe') -Value 'changed'
  $noMarker = New-TestTrial 'aaa222'
  Set-Content -LiteralPath (Join-Path (Split-Path $noMarker) 'trial-qa.marker') -Value 'someone else'
  $r = Invoke-RainfallUpdateTrialRetention $root $empty -Now $now
  Check ($r.removed -eq 2 -and $r.errors -eq 2 -and !(Test-Path -LiteralPath $old) -and !(Test-Path -LiteralPath $pkg)) 'Only verified application and NuGet package should expire.'
  foreach ($path in $other,$tampered,$noMarker,$invalid,(Join-Path $pendingRoot 'app-0.12.0-preview58'),(Join-Path $dir 'data/library.sqlite'),(Join-Path $dir 'trial-qa.marker')) {
    Check (Test-Path -LiteralPath $path) "Expected to keep $path"
  }
  $r = Invoke-RainfallUpdateTrialRetention $root $empty -Now $now
  Check (!$r.removed) 'Repeated cleanup must be a no-op.'
  'PASS: update trials, incomplete acceptance, protection, ownership, unexpected data, tampering, repeat cleanup'
} finally {
  $fixture = Get-RainfallArtifactChild $WorkspaceRoot $root
  $files = @(Get-RainfallArtifactFiles $fixture)
  Remove-RainfallArtifactTree $fixture $files
}
