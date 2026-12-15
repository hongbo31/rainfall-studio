#Requires -Version 7.0
[CmdletBinding()]
param([string]$Workspace = $env:RAINFALL_WEB_WORKSPACE, [string]$BuildRoot = $env:RAINFALL_BUILD_ROOT)

$ErrorActionPreference = 'Stop'
$source = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$parent = Split-Path $source -Parent
$leaf = Split-Path $source -Leaf
$workspace = [IO.Path]::GetFullPath($(if ($Workspace) { $Workspace } else { Join-Path $parent "$leaf-browser-dev" }), $source)
$buildRoot = [IO.Path]::GetFullPath($(if ($BuildRoot) { $BuildRoot } else { Join-Path $parent "$leaf-build" }), $source)
. (Join-Path $PSScriptRoot 'Build-ArtifactRetention.ps1')
if ((Test-RainfallPathOverlap $source $workspace) -or (Test-RainfallPathOverlap $source $buildRoot) -or
    (Test-RainfallPathOverlap $workspace $buildRoot)) { throw 'Invalid retention workspace boundaries.' }
Assert-RainfallPhysicalPath $workspace
Assert-RainfallPhysicalPath $buildRoot
$worker = Join-Path $PSScriptRoot 'Invoke-RainfallFileRetention.ps1'
$pwsh = Join-Path $workspace 'tools/pwsh/pwsh.exe'
if (!(Test-Path -LiteralPath $pwsh -PathType Leaf)) { $pwsh = (Get-Process -Id $PID).Path }
Assert-RainfallPhysicalPath $worker
Assert-RainfallPhysicalPath $pwsh
$user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$arguments = '-NoProfile -NonInteractive -WindowStyle Hidden -File "{0}" -Workspace "{1}" -BuildRoot "{2}" -Apply' -f $worker,$workspace,$buildRoot
$action = New-ScheduledTaskAction -Execute $pwsh -Argument $arguments -WorkingDirectory $source
$hourly = New-ScheduledTaskTrigger -Once -At ((Get-Date).AddMinutes(2)) -RepetitionInterval ([TimeSpan]::FromHours(1))
$logon = New-ScheduledTaskTrigger -AtLogOn -User $user
$settings = New-ScheduledTaskSettingsSet -Hidden -StartWhenAvailable -MultipleInstances IgnoreNew `
    -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::FromMinutes(45))
$taskName = 'Rainfall Studio 七天文件清理'
$existing = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
if ($existing -and $existing.Actions.Arguments -notlike ('*' + $worker + '*')) {
    throw 'Existing retention task belongs to a different checkout.'
}
$registered = $null
foreach ($mode in @('S4U', 'Interactive')) {
    try {
        $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType $mode -RunLevel Limited
        $registered = Register-ScheduledTask -TaskName $taskName -Action $action -Trigger @($hourly,$logon) -Principal $principal `
            -Settings $settings -Description '按七天保留规则清理可重建的 Rainfall Studio 文件。' -Force -ErrorAction Stop
        if ($registered) { break }
    } catch {
        Write-Warning "Task Scheduler ($mode): $($_.Exception.Message)"
    }
}
$runPath = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$runName = 'RainfallStudioFileRetention'
$watcher = Join-Path $PSScriptRoot 'Watch-RainfallFileRetention.ps1'
if (!(Test-Path -LiteralPath $runPath)) { New-Item -Path $runPath -Force | Out-Null }
$saved = (Get-ItemProperty -LiteralPath $runPath).$runName
if ($registered) {
    if ($saved -and $saved.Contains('"' + $watcher + '"', [StringComparison]::OrdinalIgnoreCase)) {
        Remove-ItemProperty -LiteralPath $runPath -Name $runName
    }
    $registered | Select-Object TaskName, State, @{n='LogonMode';e={$_.Principal.LogonType}}
    return
}
if ($saved -and !$saved.Contains('"' + $watcher + '"', [StringComparison]::OrdinalIgnoreCase)) {
    throw 'Existing retention supervisor belongs to a different checkout.'
}
Assert-RainfallPhysicalPath $watcher
$watchArguments = '-NoProfile -NonInteractive -WindowStyle Hidden -File "{0}" -Workspace "{1}" -BuildRoot "{2}"' -f $watcher,$workspace,$buildRoot
$value = '"{0}" {1}' -f $pwsh,$watchArguments
New-ItemProperty -LiteralPath $runPath -Name $runName -PropertyType String -Value $value -Force -ErrorAction Stop | Out-Null
if ((Get-ItemPropertyValue -LiteralPath $runPath -Name $runName) -cne $value) { throw 'Retention startup registration did not persist.' }
$process = Start-Process -FilePath $pwsh -ArgumentList $watchArguments -WindowStyle Hidden -WorkingDirectory $source -PassThru
[pscustomobject]@{ TaskName = $runName; State = 'Started'; LogonMode = 'User startup'; Pid = $process.Id }
