#Requires -Version 7.0
[CmdletBinding()]
param([Parameter(Mandatory)][string]$Workspace, [Parameter(Mandatory)][string]$BuildRoot)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'Build-ArtifactRetention.ps1')
if (![IO.Path]::IsPathFullyQualified($Workspace) -or ![IO.Path]::IsPathFullyQualified($BuildRoot)) {
    throw 'Retention supervisor requires absolute roots.'
}
Assert-RainfallPhysicalPath $Workspace
$guardPath = Join-Path $Workspace '.rainfall-background-retention.lock'
Assert-RainfallPhysicalPath $guardPath
try { $lease = [IO.File]::Open($guardPath, 'OpenOrCreate', 'ReadWrite', 'None') }
catch [IO.IOException] { return }

$watcher = $MyInvocation.MyCommand.Path
$worker = Join-Path $PSScriptRoot 'Invoke-RainfallFileRetention.ps1'
$pwsh = Join-Path $PSHOME 'pwsh.exe'
$statusPath = Join-Path $Workspace 'retention-supervisor.json'
$key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$last = [DateTimeOffset]::MinValue
$lastCheck = $last
$day = ''
try {
    while ($true) {
        if (!(Test-Path -LiteralPath $key)) { break }
        $entry = (Get-ItemProperty -LiteralPath $key).RainfallStudioFileRetention
        if (!$entry -or !$entry.Contains('"' + $watcher + '"', [StringComparison]::OrdinalIgnoreCase)) { break }
        $now = [DateTimeOffset]::UtcNow
        $today = $now.ToOffset([TimeSpan]::FromHours(8)).ToString('yyyy-MM-dd')
        if ($today -ne $day -or $now -lt $last -or $now -ge $last.AddHours(1) -or
            ($lastCheck -ne [DateTimeOffset]::MinValue -and ($now - $lastCheck).TotalMinutes -ge 2)) {
            & $pwsh -NoProfile -NonInteractive -File $worker -Workspace $Workspace -BuildRoot $BuildRoot -Apply | Out-Null
            $last = [DateTimeOffset]::UtcNow
            $day = $last.ToOffset([TimeSpan]::FromHours(8)).ToString('yyyy-MM-dd')
            Assert-RainfallPhysicalPath $statusPath
            @{ lastStartedAt=$now.ToString('o'); lastEndedAt=$last.ToString('o'); exitCode=$LASTEXITCODE; pid=$PID } |
                ConvertTo-Json -Compress | Set-Content -LiteralPath $statusPath -Encoding utf8NoBOM
        }
        $lastCheck = [DateTimeOffset]::UtcNow
        Start-Sleep -Seconds 30
    }
} finally { $lease.Dispose() }
