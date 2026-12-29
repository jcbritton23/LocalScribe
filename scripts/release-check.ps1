$ErrorActionPreference = "Stop"

function Read-JsonVersion {
    param([string]$Path)
    $json = Get-Content -Raw -Path $Path | ConvertFrom-Json
    return [string]$json.version
}

function Read-CargoVersion {
    param([string]$Path)
    $line = Select-String -Path $Path -Pattern '^\s*version\s*=\s*".*"' | Select-Object -First 1
    if (-not $line) { throw "Could not find Cargo version in $Path" }
    if ($line.Line -match 'version\s*=\s*"([^"]+)"') { return $matches[1] }
    throw "Could not parse Cargo version line in $Path"
}

$repoRoot = Split-Path -Parent $PSScriptRoot
$appPackageJson = Join-Path $repoRoot "app/package.json"
$tauriConfig = Join-Path $repoRoot "app/src-tauri/tauri.conf.json"
$cargoToml = Join-Path $repoRoot "app/src-tauri/Cargo.toml"

$vApp = Read-JsonVersion -Path $appPackageJson
$vTauri = Read-JsonVersion -Path $tauriConfig
$vCargo = Read-CargoVersion -Path $cargoToml

Write-Host "app/package.json version:       $vApp"
Write-Host "app/src-tauri/tauri.conf.json: $vTauri"
Write-Host "app/src-tauri/Cargo.toml:      $vCargo"

if (($vApp -ne $vTauri) -or ($vApp -ne $vCargo)) {
    Write-Error "Version mismatch detected. Align versions before release."
    exit 1
}

Write-Host "Version check OK: $vApp"
