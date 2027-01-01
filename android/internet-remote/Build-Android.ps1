#Requires -Version 7.0
[CmdletBinding()]
param(
    [string] $BuildRoot,
    [string] $StudioHome = (Join-Path $env:ProgramFiles 'Android/Android Studio'),
    [string] $JavaHome = $env:JAVA_HOME,
    [string] $D8Jar,
    [switch] $ArmOnly
)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$repo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
if (!$BuildRoot) { $BuildRoot = Join-Path (Split-Path -Parent $repo) ((Split-Path -Leaf $repo) + '-build/internet-remote') }
$BuildRoot = [IO.Path]::GetFullPath($BuildRoot, $repo)
if (!$JavaHome) { $JavaHome = Join-Path $StudioHome 'jbr' }
if (!$D8Jar) { $D8Jar = Join-Path $StudioHome 'plugins/android/lib/r8.jar' }
$java = Join-Path $JavaHome 'bin/java.exe'
$javac = Join-Path $JavaHome 'bin/javac.exe'
$jar = Join-Path $JavaHome 'bin/jar.exe'
$keytool = Join-Path $JavaHome 'bin/keytool.exe'
$cache = Join-Path $BuildRoot 'tools'
$run = Join-Path $BuildRoot ('apk-' + [guid]::NewGuid().ToString('N').Substring(0,12))
$signing = Join-Path $BuildRoot 'signing'
New-Item -ItemType Directory -Path $run,$cache,$signing -Force | Out-Null
$lock = [IO.File]::Open((Join-Path $BuildRoot 'build.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
try {
    function Get-VerifiedTool([string] $url, [string] $hash) {
        $name = Split-Path -Leaf ([uri]$url).AbsolutePath
        $file = Join-Path $cache $name
        if (!(Test-Path -LiteralPath $file)) {
            $download = Join-Path $run $name
            Invoke-WebRequest -Uri $url -OutFile $download -TimeoutSec 120
            if ((Get-FileHash -LiteralPath $download).Hash -ne $hash) { throw "Unexpected file hash for $name" }
            Move-Item -LiteralPath $download -Destination $file
        }
        if ((Get-FileHash -LiteralPath $file).Hash -ne $hash) { throw "Unexpected file hash for $name" }
        return $file
    }
    $aaptJar = Get-VerifiedTool 'https://dl.google.com/dl/android/maven2/com/android/tools/build/aapt2/8.13.2-14304508/aapt2-8.13.2-14304508-windows.jar' '5DC730C3DC454B76D779A46036C06FD9C874039A31E22214434ECDBE64C3300A'
    $signer = Get-VerifiedTool 'https://dl.google.com/dl/android/maven2/com/android/tools/build/apksig/8.13.2/apksig-8.13.2.jar' 'C070ED1394629D74641AA0906F60B2FFA1EE77E6366A1F93437F59717B1AEB89'
    $qrCore = Get-VerifiedTool 'https://repo.maven.apache.org/maven2/com/google/zxing/core/3.5.3/core-3.5.3.jar' '8D8064C1636FDAEF7189DD9055C7D59950A8940A12F2293956446EC3C109FD82'
    $android = Get-VerifiedTool 'https://repo.maven.apache.org/maven2/org/robolectric/android-all/15-robolectric-14663667-2/android-all-15-robolectric-14663667-2.jar' '34FFC4B2AB328BB255D5E4752A20D50F815A739DBE4340B6819057B2F56CC132'
    $rtc = Get-VerifiedTool 'https://repo.maven.apache.org/maven2/io/github/webrtc-sdk/android/150.7871.10/android-150.7871.10.aar' 'A7FCE0BD117E52E7DCF5F89A8A706FF4B7C03FB54F496FB404A03F87B215E343'
    $aaptDir = Join-Path $run 'aapt'
    $rtcDir = Join-Path $run 'rtc'
    [IO.Compression.ZipFile]::ExtractToDirectory($aaptJar, $aaptDir)
    [IO.Compression.ZipFile]::ExtractToDirectory($rtc, $rtcDir)
    $aapt = Join-Path $aaptDir 'aapt2.exe'
    $rtcClasses = Join-Path $rtcDir 'classes.jar'
    $classes = Join-Path $run 'classes'
    $dex = Join-Path $run 'dex'
    $unsigned = Join-Path $run 'unsigned.apk'
    $resources = Join-Path $run 'resources.zip'
    $bytecode = Join-Path $run 'classes.jar'
    $temp = '-Djava.io.tmpdir=' + $run
    New-Item -ItemType Directory -Path $classes,$dex | Out-Null
    & $aapt compile --dir (Join-Path $PSScriptRoot 'res') -o $resources
    & $aapt link -I $android --manifest (Join-Path $PSScriptRoot 'AndroidManifest.xml') -0 arsc -o $unsigned $resources
    $sources = @(Get-ChildItem -LiteralPath (Join-Path $PSScriptRoot 'src') -Recurse -File -Filter '*.java' | Select-Object -ExpandProperty FullName)
    & $javac --release 8 -Xlint:-options -encoding UTF-8 -cp "$android;$rtcClasses;$qrCore" -d $classes @sources
    & $jar --create --file $bytecode -C $classes .
    & $java $temp -cp $D8Jar com.android.tools.r8.D8 --release --min-api 26 --lib $android --lib $JavaHome --output $dex $rtcClasses $qrCore $bytecode
    $archive = [IO.Compression.ZipFile]::Open($unsigned, [IO.Compression.ZipArchiveMode]::Update)
    try {
        foreach ($file in (Get-ChildItem $dex -Filter 'classes*.dex')) {
            [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $file.FullName, $file.Name) | Out-Null
        }
        $libraries = @(Get-ChildItem (Join-Path $rtcDir 'jni') -Filter '*.so' -Recurse -File)
        if ($ArmOnly) {
            $armAbis = @('arm64-v8a', 'armeabi-v7a')
            $libraries = @($libraries | Where-Object { $_.Directory.Name -in $armAbis })
            foreach ($abi in $armAbis) {
                if (!($libraries | Where-Object { $_.Directory.Name -eq $abi })) { throw "Missing WebRTC library for $abi" }
            }
        }
        foreach ($library in $libraries) {
            $entry = 'lib/' + $library.Directory.Name + '/' + $library.Name
            [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $library.FullName, $entry) | Out-Null
        }
    } finally { $archive.Dispose() }
    $keyStore = Join-Path $signing 'rainfall-remote.p12'
    $passwordFile = Join-Path $signing 'signing-password.key'
    if (!(Test-Path -LiteralPath $passwordFile)) {
        [IO.File]::WriteAllText($passwordFile, [Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(32)))
    }
    $env:RAINFALL_REMOTE_SIGNING_PASSWORD = [IO.File]::ReadAllText($passwordFile).Trim()
    if (!(Test-Path -LiteralPath $keyStore)) {
        & $keytool -genkeypair -storetype PKCS12 -keystore $keyStore -storepass:env RAINFALL_REMOTE_SIGNING_PASSWORD `
            -alias rainfall-remote -keyalg RSA -keysize 3072 -validity 7305 -dname 'CN=Rainfall Studio Remote Assist' -noprompt
    }
    $apk = Join-Path $run 'Rainfall-Remote.apk'
    & $java $temp -cp $signer (Join-Path $PSScriptRoot 'tools/SignApk.java') $unsigned $apk $keyStore
    & $aapt dump badging $apk
    $hash = (Get-FileHash -LiteralPath $apk).Hash.ToLowerInvariant()
    Set-Content -LiteralPath ($apk + '.sha256') -Value "$hash  Rainfall-Remote.apk" -Encoding utf8NoBOM
    $manifestText = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'AndroidManifest.xml') -Raw
    $versionName = [regex]::Match($manifestText, 'android:versionName="([^"]+)"').Groups[1].Value
    $versionCode = [int][regex]::Match($manifestText, 'android:versionCode="(\d+)"').Groups[1].Value
    $latest = [ordered]@{
        versionCode = $versionCode
        versionName = $versionName
        sha256 = $hash
        size = (Get-Item -LiteralPath $apk).Length
        apkUrl = '/Rainfall-Remote.apk'
        publishedAt = (Get-Date).ToString('o')
    }
    Set-Content -LiteralPath ($apk + '.latest.json') -Value ($latest | ConvertTo-Json -Compress) -Encoding utf8NoBOM
    Write-Output "RAINFALL_REMOTE_ANDROID_APK=$apk"
} finally {
    [Environment]::SetEnvironmentVariable('RAINFALL_REMOTE_SIGNING_PASSWORD', $null)
    $lock.Dispose()
}
