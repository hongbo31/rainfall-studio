# Loaded by Build-Latest.ps1 after the normal build retention helpers.

function Get-RainfallIsolatedPackagingSettings([string]$LauncherRoot, [string]$ExplicitRoot) {
  $file = Join-Path $LauncherRoot 'isolated-packaging-root.json'
  Assert-RainfallPhysicalPath $file
  $settings = $null
  if (Test-Path -LiteralPath $file -PathType Leaf) {
    $item = Get-Item -LiteralPath $file
    if ($item.Length -gt 4096) { throw '隔离打包目录配置过大。' }
    $settings = Get-Content -LiteralPath $file -Raw | ConvertFrom-Json
    if ($settings.format -ne 1 -or $settings.root -isnot [string] -or
        ![IO.Path]::IsPathFullyQualified($settings.root) -or
        @($settings.keepRuns | Where-Object { $_ -and $_ -cnotmatch '^run-[a-z0-9][a-z0-9-]*$' }).Count) {
      throw '无法识别隔离打包目录配置。'
    }
  }
  $root = if ($ExplicitRoot) { $ExplicitRoot } else { $settings.root }
  if (!$root) { return }
  if (![IO.Path]::IsPathFullyQualified($root)) { throw '隔离打包根目录必须是绝对路径。' }
  $root = Get-RainfallAbsolutePath $root
  $kept = if ($settings) {
    foreach ($name in $settings.keepRuns) { Join-Path $settings.root $name }
  }
  [pscustomobject]@{ Root = $root; KeptPaths = @($kept | Where-Object { $_ }) }
}

function Read-RainfallIsolatedPackagingRecord([string]$Run, [string]$BuildRoot) {
  $inputsPath = Join-Path $Run 'inputs.json'
  $proofPath = Join-Path $Run 'acceptance.json'
  foreach ($path in @($inputsPath, $proofPath)) {
    if (!(Test-Path -LiteralPath $path -PathType Leaf)) { return }
    $file = Get-RainfallArtifactChild $Run $path
    if ($file.Length -gt 65536) { return }
  }
  $inputs = Get-Content -LiteralPath $inputsPath -Raw | ConvertFrom-Json
  $proof = Get-Content -LiteralPath $proofPath -Raw | ConvertFrom-Json
  $id = $proof.run.id
  $output = Join-Path $Run 'deliverables'
  if ($inputs.workspaceRoot -ine $Run -or $inputs.buildRoot -ine $BuildRoot -or $inputs.output -ine $output -or
      $id -cnotmatch '^rsb-[a-f0-9]{8}$' -or $proof.sourceCommit -cnotmatch '^[a-f0-9]{40}$' -or
      $inputs.isolatedCommit -cne $proof.sourceCommit -or ($proof.buildExitCode -isnot [long] -and $proof.buildExitCode -isnot [int]) -or
      $proof.buildExitCode -ne 0 -or $proof.scratchRemovedAutomatically -isnot [bool] -or !$proof.scratchRemovedAutomatically -or
      $proof.run.path -ine (Join-Path $BuildRoot "runs/$id")) { return }
  $records = Join-Path $BuildRoot 'records'
  $receipt = Join-Path $records "$id.json"
  if ($proof.record -ine $receipt -or !(Test-Path -LiteralPath $receipt -PathType Leaf)) { return }
  $receiptFile = Get-RainfallArtifactChild $records $receipt
  $record = Get-RainfallRecordedOutputs $receiptFile $Run
  if (!$record -or $record.Commit -cne $proof.sourceCommit -or
      @($record.Groups.Keys).Count -ne 3) { return }
  foreach ($kind in @('archive', 'installer', 'feed')) {
    if (!$record.Groups[$kind] -or @($record.Groups[$kind].Keys | Where-Object {
        !(Test-RainfallRetentionChild $output $_)
      }).Count -or !@(Get-RainfallVerifiedOutputFiles $record $kind ([datetime]::MaxValue) $null).Count) { return }
  }
  $inputs
}

function Invoke-RainfallIsolatedPackagingRetention {
  [CmdletBinding()]
  param([string]$Root, [string[]]$ActivePaths, $Protection)

  if (![IO.Path]::IsPathFullyQualified($Root)) { throw '隔离打包根目录必须是绝对路径。' }
  $rootPath = Get-RainfallAbsolutePath $Root
  Assert-RainfallPhysicalPath $rootPath
  if ($rootPath -eq [IO.Path]::GetPathRoot($rootPath)) { throw '隔离打包根目录不能是磁盘根目录。' }
  $bytes = 0L
  $directories = 0
  $errors = 0
  foreach ($run in Get-ChildItem -LiteralPath $rootPath -Directory -Filter 'run-*' -Force) {
    if ($run.Name -cnotmatch '^run-[a-z0-9][a-z0-9-]*$') { continue }
    $prefix = $run.FullName + '\'
    if (@($ActivePaths | Where-Object { Test-RainfallPathOverlap $run.FullName $_ }).Count -or
        (Test-RainfallArtifactProtected $run.FullName $Protection) -or
        ($Protection.Processes | Where-Object {
          $_.CommandLine -and $_.CommandLine.Replace('/', '\').Contains($prefix, [StringComparison]::OrdinalIgnoreCase)
        } | Select-Object -First 1)) { continue }
    $build = Join-Path $run.FullName 'build'
    $targets = @('code', 'base', 'build/cache' | ForEach-Object { Join-Path $run.FullName $_ } |
      Where-Object { Test-Path -LiteralPath $_ })
    if (!$targets.Count -or !(Test-Path -LiteralPath (Join-Path $build 'build.lock') -PathType Leaf)) { continue }
    $lock = $null
    try {
      $null = Get-RainfallArtifactChild $rootPath $run.FullName
      $lock = Open-RainfallBuildLock $build
      $runs = Join-Path $build 'runs'
      Assert-RainfallPhysicalPath $runs
      if (!(Test-Path -LiteralPath $runs -PathType Container) -or
          (Get-ChildItem -LiteralPath $runs -Force | Select-Object -First 1)) { continue }
      $inputs = Read-RainfallIsolatedPackagingRecord $run.FullName $build
      if (!$inputs) { continue }
      foreach ($target in $targets) {
        try {
          if (Test-RainfallArtifactProtected $target $Protection) { continue }
          $directory = Get-RainfallArtifactChild (Split-Path -Parent $target) $target
          if (!$directory.PSIsContainer) { continue }
          if ($directory.Name -eq 'cache') {
            $bytes += Remove-RainfallBuildCaches $target $inputs.output $Protection
            foreach ($child in @((Join-Path $target 'downloads'), (Join-Path $target 'npm'), $target)) {
              if (Test-Path -LiteralPath $child -PathType Container) {
                $empty = Get-RainfallArtifactChild (Split-Path -Parent $child) $child
                if (!(Get-ChildItem -LiteralPath $empty.FullName -Force | Select-Object -First 1)) {
                  [IO.Directory]::Delete($empty.FullName)
                }
              }
            }
            if (!(Test-Path -LiteralPath $target)) { $directories++ }
            continue
          }
          $files = @(Get-RainfallArtifactFiles $directory)
          if ($directory.Name -eq 'code') {
            if (Test-RainfallCacheHasData $target $files) { continue }
            $gitRoot = & git.exe --no-optional-locks -C $target rev-parse --show-toplevel
            if ($LASTEXITCODE -ne 0 -or (Get-RainfallAbsolutePath $gitRoot) -ine $target) { continue }
            $head = & git.exe --no-optional-locks -C $target rev-parse HEAD
            if ($LASTEXITCODE -ne 0 -or $head -cne $inputs.isolatedCommit) { continue }
            $changes = @(& git.exe --no-optional-locks -C $target status --porcelain --ignored --untracked-files=all)
            if ($LASTEXITCODE -ne 0 -or $changes.Count) { continue }
          } else {
            $package = @($files | Where-Object Name -CMatch '^RainfallStudioClient-[0-9a-zA-Z.-]+-full\.nupkg$')
            if ($files.Count -ne 2 -or $package.Count -ne 1 -or $inputs.baseSha256 -cnotmatch '^[a-f0-9]{64}$' -or
                [IO.Path]::GetRelativePath($target, $package[0].DirectoryName) -cnotmatch '^update-feed\\[0-9a-zA-Z.-]+$' -or
                @($files | Where-Object FullName -EQ (Join-Path $package[0].DirectoryName 'RELEASES')).Count -ne 1 -or
                (Get-FileHash -LiteralPath $package[0].FullName -Algorithm SHA256).Hash -ine $inputs.baseSha256) { continue }
          }
          $size = [long](($files | Measure-Object -Property Length -Sum).Sum)
          Remove-RainfallArtifactTree $directory $files
          $bytes += $size
          $directories++
        } catch {
          $errors++
          Write-Warning "保留无法清理的隔离打包副本 $target。$($_.Exception.Message)"
        }
      }
    } catch {
      $errors++
      Write-Warning "跳过本轮无法核对的隔离打包目录 $($run.FullName)。$($_.Exception.Message)"
    } finally {
      if ($lock) { $lock.Dispose() }
    }
  }
  [pscustomobject]@{ directories = $directories; bytes = $bytes; errors = $errors }
}
