param(
    [string]$BindHost = "127.0.0.1",
    [int]$Port = 3080,
    [string]$Token = "",
    [string]$Cwd = (Get-Location).Path,
    [string]$AgyBin = ""
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$BridgeEntry = Join-Path $RepoRoot "packages\agy-dsh-bridge\bin\agy-bridge.mjs"

if (-not $Token) {
    $bytes = New-Object byte[] 24
    [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    $Token = ([Convert]::ToBase64String($bytes)).TrimEnd('=').Replace('+', '-').Replace('/', '_')
}

if (-not $AgyBin) {
    if ($env:AGY_BIN -and (Test-Path $env:AGY_BIN)) {
        $AgyBin = $env:AGY_BIN
    } elseif (Get-Command "agy.exe" -ErrorAction SilentlyContinue) {
        $AgyBin = (Get-Command "agy.exe").Source
    } elseif (Test-Path "D:\AntigravityCLI\agy.exe") {
        $AgyBin = "D:\AntigravityCLI\agy.exe"
    }
}

$argsList = @($BridgeEntry, "--host", $BindHost, "--port", "$Port", "--token", $Token, "--cwd", $Cwd)
if ($AgyBin) {
    $argsList += @("--agy-bin", $AgyBin)
}

Write-Host "Starting AGY Go PC Bridge..." -ForegroundColor Cyan
Write-Host "  Workspace : $Cwd"
Write-Host "  Bind Host : $BindHost`:$Port"
if ($BindHost -eq "0.0.0.0") {
    Write-Host "  LAN/Tailscale: Connect AGY Go on Android to http://<PC-IP>:$Port/?token=$Token" -ForegroundColor Green
} else {
    Write-Host "  SSH Tunnel : Connect AGY Go in SSH mode -> http://127.0.0.1:$Port/?token=$Token" -ForegroundColor Green
}

& node @argsList
