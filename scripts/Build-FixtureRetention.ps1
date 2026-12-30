# Payload-only recovery for older unmarked test workspaces. Caller holds build.lock.
# Do not walk profiles, databases, source checkouts or user export directories.
function Get-RainfallFixtureCandidates([string]$Root, [int]$Depth = 0) {
  foreach ($folder in [IO.DirectoryInfo]::new($Root).EnumerateDirectories()) {
    if ($folder.Attributes -band [IO.FileAttributes]::ReparsePoint -or
        $folder.Name -match '^(?:2026-10-15|20261015|\.git|node_modules|out|records|cache|runs|credentials|backups?|installed|user-data|browser-sessions|production|media|data|runtime|prepared|resources|tools|build)$') { continue }
    if ($folder.Name -cmatch '^rainfall-fanqie-download-[A-Za-z0-9]{6}$') {
      $file = Join-Path $folder.FullName 'downloads/素素_陈白_狐_国语苦情/压缩版权材料_版权证明.zip'
      if ([IO.File]::Exists($file)) {
        try { Assert-RainfallPhysicalPath $file } catch { continue }
        [IO.FileInfo]::new($file)
      }
      continue
    }
    if ($Depth -eq 0 -and $folder.Name -cmatch '^performance-governance-[a-z0-9-]+$') {
      foreach ($sample in $folder.EnumerateDirectories()) {
        if ($sample.Name -cnotmatch '^(?:scan-electron|media-range-probe|plan-(?:detail|confirm)-material-fixture|synth-download)-[a-zA-Z0-9]{6}$' -or
            $sample.Attributes -band [IO.FileAttributes]::ReparsePoint) { continue }
        foreach ($part in 'downloads','media/sha256','prepared/tme-ai') {
          $inside = Join-Path $sample.FullName $part
          if (![IO.Directory]::Exists($inside)) { continue }
          try { Assert-RainfallPhysicalPath $inside } catch { continue }
          foreach ($leaf in [IO.DirectoryInfo]::new($inside).EnumerateDirectories()) {
            if ($leaf.Attributes -band [IO.FileAttributes]::ReparsePoint -or
                $leaf.Name -in @('2026-10-15','20261015')) { continue }
            foreach ($wave in $leaf.EnumerateFiles('*.wav')) {
              if ($wave.Length -in 46137344,46137388) { $wave }
            }
          }
        }
        if ($sample.Name.StartsWith('synth-download-')) { $sample.EnumerateFiles('*.wav') }
      }
    }
    if ($Depth -lt 4 -and ($Depth -eq 0 -or $folder.Name -match '^(?:temp.*|tmp.*|qa|integration|comparison.*|verification|automation-mode-.*|candidate-build|[a-z0-9-]+-[a-f0-9]{8})$')) {
      Get-RainfallFixtureCandidates $folder.FullName ($Depth + 1)
    }
  }
}

function Invoke-RainfallFixtureRetention {
  [CmdletBinding(SupportsShouldProcess)]
  param([Parameter(Mandatory)][string]$BuildRoot,[Parameter(Mandatory)]$Protection,
    [Parameter(Mandatory)][datetime]$Cutoff,$CombinedMeasurement)
  $root = Get-RainfallAbsolutePath $BuildRoot
  Assert-RainfallPhysicalPath $root
  if (!$Protection -or $null -eq $Protection.Paths -or $null -eq $Protection.Processes) { throw 'Missing fixture protection.' }
  $report = [ordered]@{ scanned = 0; verified = 0; removed = 0; errors = 0; skipped = 0 }
  $measurement = New-RainfallRemovalMeasurement $root $CombinedMeasurement
  # tests/fanqie-downloads.test.mjs (200 MiB + 1), synthetic PCM benchmark,
  # scripts/performance/{plan-center-history,work-audio-export-journey}.mjs.
  $digests = @{
    '209715201' = @('f6740c3a6e11a17af819b43ca15b08c4f037cb149eb86122500512ec3217f3e1')
    '46137344' = @('e54c983f7e2e67af89792cf9745473aacb404824a21e42292fda9d14cb3fade5','79d52abbfa09f99570ad5b833dc2361fadc712cf209dd3cc1aa7adc9ddbea75e')
    # Legacy range tests also used a zero-filled 44 MiB PCM body with a final
    # discriminator byte of 1, 2, 3, 4 or 56. Require the full file digest.
    '46137388' = @('53938f33e2d77076e00bb39da97fdfd39957082c21df598cce1388e675ba30be','4aca1a3be3df6b23ab5e0089af06ced3ae10e72b70b4e2ed39bd7a63d412b251','78dc7202e704486879ebb0fd6a3aa4851eba111ca7ba19fd28c7708f1d156380',
      '1240ced3cd71fb850c89aacd0827fc51c863d2d29f578bb7ed405a24d98b2e23', '41a43fe5bfc6a6022b92e35ba84a8f997b79e12d4c6fb99eb8e84257312d183b',
      '5803ac06bd601d493bb16bdc190d79ec5c03c3d9d0d516eba7db134baf8bb366', '69b3729fb1d61d3ce33665e46bc92a8cb3b72beb672a9e74e1c4bd46d920d2e4',
      'ae0f1b3d1d7ad720e6055225d0411f73e56f96c1a2535565a5a2f212881f8ff8')
  }
  $scopes = @{}
  foreach ($entry in Get-RainfallFixtureCandidates $root) {
    try {
      $report.scanned++
      $scope = $entry.Directory
      while ($scope.Parent.FullName -ne $root) { $scope = $scope.Parent }
      if (!$scopes.ContainsKey($scope.FullName)) { $scopes[$scope.FullName] = Test-RainfallArtifactProtected $scope.FullName $Protection }
      if ($entry.LastWriteTimeUtc -gt $Cutoff -or $entry.CreationTimeUtc -gt $Cutoff -or
          !$digests.ContainsKey([string]$entry.Length) -or
          $scopes[$scope.FullName] -or $entry.FullName -match '(^|[\\/])2026-10-15([\\/]|$)') { $report.skipped++; continue }
      $file = Get-RainfallArtifactChild $entry.DirectoryName $entry.FullName
      if (($file.Extension -eq '.zip') -ne ($file.Length -eq 209715201) -or
          (Get-FileHash -LiteralPath $file.FullName).Hash -notin $digests[[string]$entry.Length]) {
        $report.skipped++; continue
      }
      $report.verified++
      if (!$PSCmdlet.ShouldProcess($file.FullName,'Remove byte-identical synthetic fixture')) { continue }
      $identity = Get-RainfallRemovalFiles @($file)
      Assert-RainfallPhysicalPath $file.FullName
      Remove-RainfallArtifactFile $file
      Add-RainfallRemovedFiles $measurement @($identity)
      $report.removed++
    } catch { $report.errors++ }
  }
  $report.space = Get-RainfallRemovalMeasurement $measurement
  [pscustomobject]$report
}
