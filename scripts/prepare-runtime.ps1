$ErrorActionPreference = 'Stop'
$Project = Split-Path -Parent $PSScriptRoot
$Runtime = Join-Path $Project 'tools\installer'
New-Item -ItemType Directory -Force $Runtime | Out-Null

function Get-Download($Url, $Destination) {
    curl.exe -fsSL --retry 2 $Url -o $Destination
    if ($LASTEXITCODE -ne 0) { throw "Could not download $Url" }
}

function Confirm-Checksum($Path, $Expected) {
    if ((Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -ne $Expected) {
        throw "SHA-256 verification failed for $Path"
    }
}

$MediaVersion = '2026.10.26'
$NodeVersion = 'v24.19.0'
$FfmpegVersion = '9.0.2'
$MediaRelease = "https://github.com/yt-dlp/yt-dlp/releases/download/$MediaVersion"
$NodeRelease = "https://nodejs.org/dist/$NodeVersion"
$FfmpegRelease = "https://www.gyan.dev/ffmpeg/builds/packages/ffmpeg-$FfmpegVersion-essentials_build.zip"

if (!(Test-Path (Join-Path $Runtime 'yt-dlp.exe'))) {
    $Checksums = Join-Path $Runtime 'SHA2-256SUMS'
    $Pending = Join-Path $Runtime 'yt-dlp.exe.download'
    Get-Download "$MediaRelease/SHA2-256SUMS" $Checksums
    Get-Download "$MediaRelease/yt-dlp.exe" $Pending
    $Expected = (Select-String -LiteralPath $Checksums -Pattern '^[a-f0-9]{64}\s+\*?yt-dlp\.exe$').Line.Split()[0]
    Confirm-Checksum $Pending $Expected
    Move-Item -LiteralPath $Pending -Destination (Join-Path $Runtime 'yt-dlp.exe')
}

if (!(Test-Path (Join-Path $Runtime 'node.exe'))) {
    $Checksums = Join-Path $Runtime 'node-checksums.txt'
    $Pending = Join-Path $Runtime 'node.exe.download'
    Get-Download "$NodeRelease/SHASUMS256.txt" $Checksums
    Get-Download "$NodeRelease/win-x64/node.exe" $Pending
    $Expected = (Select-String -LiteralPath $Checksums -Pattern '^[a-f0-9]{64}\s+win-x64/node\.exe$').Line.Split()[0]
    Confirm-Checksum $Pending $Expected
    Move-Item -LiteralPath $Pending -Destination (Join-Path $Runtime 'node.exe')
}

if (!(Test-Path (Join-Path $Runtime 'ffmpeg.exe')) -or !(Test-Path (Join-Path $Runtime 'ffprobe.exe'))) {
    $Staging = Join-Path $Project 'tools\ffmpeg-stage'
    New-Item -ItemType Directory -Force $Staging | Out-Null
    $Archive = Join-Path $Staging 'ffmpeg.zip'
    $Checksum = Join-Path $Staging 'ffmpeg.sha256'
    Get-Download "$FfmpegRelease.sha256" $Checksum
    Get-Download $FfmpegRelease $Archive
    $Expected = (Get-Content -LiteralPath $Checksum -Raw).Trim().Split()[0]
    Confirm-Checksum $Archive $Expected
    Expand-Archive -LiteralPath $Archive -DestinationPath $Staging -Force
    $Release = Join-Path $Staging "ffmpeg-$FfmpegVersion-essentials_build"
    Copy-Item -LiteralPath (Join-Path $Release 'bin\ffmpeg.exe'), (Join-Path $Release 'bin\ffprobe.exe') -Destination $Runtime -Force
    Remove-Item -LiteralPath $Archive
}

$LicenseUrls = @{
    'Node-LICENSE.txt' = "https://raw.githubusercontent.com/nodejs/node/$NodeVersion/LICENSE"
    'yt-dlp-LICENSE.txt' = "https://raw.githubusercontent.com/yt-dlp/yt-dlp/$MediaVersion/LICENSE"
    'FFmpeg-COPYING.GPLv3.txt' = "https://raw.githubusercontent.com/FFmpeg/FFmpeg/n$FfmpegVersion/COPYING.GPLv3"
}
foreach ($License in $LicenseUrls.GetEnumerator()) {
    $Destination = Join-Path $Runtime $License.Key
    if (!(Test-Path -LiteralPath $Destination)) { Get-Download $License.Value $Destination }
}
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'third-party-notices.txt') -Destination (Join-Path $Runtime 'Third-party-notices.txt') -Force
& (Join-Path $Runtime 'ffmpeg.exe') -hide_banner -buildconf | Set-Content -Encoding utf8 (Join-Path $Runtime 'FFmpeg-build.txt')
