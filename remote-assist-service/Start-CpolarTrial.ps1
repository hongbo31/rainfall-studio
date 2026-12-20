#Requires -Version 7.0
[CmdletBinding()]
param(
    [Parameter(Mandatory)][uri] $PublicUrl,
    [Parameter(Mandatory)][string] $TurnHostAndPort,
    [Parameter(Mandatory)][string] $RelayAddress,
    [Parameter(Mandatory)][string] $TurnExecutable,
    [Parameter(Mandatory)][string] $Apk,
    [Parameter(Mandatory)][string] $StateDirectory
)
$ErrorActionPreference = 'Stop'
if ($PublicUrl.Scheme -ne 'https' -or $PublicUrl.AbsolutePath -ne '/' -or $PublicUrl.UserInfo -or $PublicUrl.Query -or $PublicUrl.Fragment) {
    throw 'Use the HTTPS origin of the dedicated signaling tunnel.'
}
if ($TurnHostAndPort -notmatch '^[A-Za-z0-9.-]+:[0-9]{1,5}$') { throw 'Use the TCP address of the dedicated TURN tunnel.' }
$apks = (Resolve-Path -LiteralPath $Apk).Path
$turn = (Resolve-Path -LiteralPath $TurnExecutable).Path
$dir = [IO.Path]::GetFullPath($StateDirectory)
New-Item -ItemType Directory -Path $dir -Force | Out-Null
$state = Join-Path $dir 'trial.json'
if (Test-Path -LiteralPath $state) { throw 'Choose a new state directory for each trial.' }
$controller = [Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(32)).TrimEnd('=').Replace('+','-').Replace('/','_')
$relay = [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
$turnProc = $null
$signalProc = $null

function Start-TrialProcess([string] $file, [string[]] $arguments, [hashtable] $settings, [string] $name) {
    $startInfo = [Diagnostics.ProcessStartInfo]::new($file)
    $startInfo.UseShellExecute = $false
    $startInfo.CreateNoWindow = $true
    $startInfo.WindowStyle = [Diagnostics.ProcessWindowStyle]::Hidden
    $startInfo.WorkingDirectory = $dir
    foreach ($argument in $arguments) { $startInfo.ArgumentList.Add($argument) }
    foreach ($entry in $settings.GetEnumerator()) { $startInfo.Environment[$entry.Key] = $entry.Value }
    $process = [Diagnostics.Process]::Start($startInfo)
    if (!$process) { throw "Unable to start $name" }
    return $process
}

try {
    $turnProc = Start-TrialProcess $turn @() @{
        RAINFALL_REMOTE_TRIAL_RELAY_IP = $RelayAddress
        RAINFALL_REMOTE_TURN_SECRET = $relay
    } 'TURN'
    $signalProc = Start-TrialProcess (Get-Command node -ErrorAction Stop).Source @((Join-Path $PSScriptRoot 'server.mjs')) @{
        RAINFALL_REMOTE_DB = (Join-Path $dir 'devices.sqlite')
        RAINFALL_REMOTE_CONTROLLER_KEY = $controller
        RAINFALL_REMOTE_TURN_SECRET = $relay
        RAINFALL_REMOTE_TURN_URLS = "turn:${TurnHostAndPort}?transport=tcp"
        RAINFALL_REMOTE_FORCE_RELAY = '1'
        RAINFALL_REMOTE_APK = $apks
        PORT = '8188'
    } 'signaling'
    for ($attempt = 0; $attempt -lt 15; $attempt++) {
        if ($signalProc.HasExited -or $turnProc.HasExited) { throw 'Trial process exited before it was ready.' }
        try { $ready = (Invoke-RestMethod 'http://127.0.0.1:8188/healthz' -TimeoutSec 2).ok; if ($ready) { break } }
        catch { Start-Sleep -Milliseconds 200 }
    }
    if (!$ready) { throw 'Signaling service did not become ready.' }
    [IO.File]::WriteAllText($state, (@{
        origin = $PublicUrl.GetLeftPart([UriPartial]::Authority)
        controller = $controller
        signalPid = $signalProc.Id
        turnPid = $turnProc.Id
    } | ConvertTo-Json))
    Write-Output "RAINFALL_REMOTE_ANDROID_DOWNLOAD=$($PublicUrl.GetLeftPart([UriPartial]::Authority))/Rainfall-Remote.apk"
} catch {
    if ($signalProc -and !$signalProc.HasExited) { $signalProc.Kill() }
    if ($turnProc -and !$turnProc.HasExited) { $turnProc.Kill() }
    throw
}
