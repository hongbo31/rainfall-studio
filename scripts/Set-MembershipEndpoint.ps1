param(
  [string]$Url,
  [switch]$Reset
)
if ($PSVersionTable.PSVersion.Major -ne 7) { throw 'PowerShell 7 required' }
$ErrorActionPreference = 'Stop'
$profile = if ($env:LOCALAPPDATA -and [IO.Path]::IsPathRooted($env:LOCALAPPDATA)) { $env:LOCALAPPDATA } else { $env:APPDATA }
if (-not $profile -or -not [IO.Path]::IsPathRooted($profile)) { throw 'APP_DATA_DIRECTORY_UNAVAILABLE' }
$directory = Join-Path $profile 'RainfallStudio'
$file = Join-Path $directory 'membership-service.json'
if ($Reset) {
  Remove-Item -LiteralPath $file -Force -ErrorAction SilentlyContinue
  Write-Output '已清除临时会员服务地址。请重新启动客户端。'
  exit 0
}
if (-not $Url) { $Url = Read-Host '输入会员后台提供的 HTTPS 服务地址' }
try { $uri = [Uri]::new($Url) } catch { throw 'MEMBERSHIP_ENDPOINT_INVALID' }
if (-not $uri.IsAbsoluteUri -or $uri.Scheme -ne 'https' -or $uri.UserInfo -or $uri.Query -or $uri.Fragment -or
  $uri.AbsolutePath -ne '/' -or $uri.Port -ne 443) { throw 'MEMBERSHIP_ENDPOINT_MUST_BE_HTTPS_ORIGIN' }
$origin = $uri.GetLeftPart([UriPartial]::Authority).TrimEnd('/')
New-Item -ItemType Directory -Path $directory -Force | Out-Null
$json = @{ version = 1; url = $origin } | ConvertTo-Json -Compress
$temporary = $file + '.tmp'
[IO.File]::WriteAllText($temporary, $json + "`n", [Text.UTF8Encoding]::new($false))
Move-Item -LiteralPath $temporary -Destination $file -Force
Write-Output '会员服务地址已保存。请重新启动客户端。'
