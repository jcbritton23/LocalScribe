param(
  [Parameter(Mandatory=$true)]
  [ValidateSet('win-x64','mac-universal','mac-arm64','mac-x64','linux-x64')]
  [string]$Platform,
  [Parameter(Mandatory=$true)]
  [string]$SourceDir
)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$dest = Join-Path $repo "app/bin/whispercpp/$Platform"

if (-not (Test-Path $SourceDir)) {
  throw "SourceDir does not exist: $SourceDir"
}

New-Item -ItemType Directory -Force -Path $dest | Out-Null
Copy-Item -Recurse -Force (Join-Path $SourceDir '*') $dest

Write-Host "Installed whisper.cpp binaries to: $dest"
Write-Host "Next: set LOCALSCRIBE_STT_RUNTIME=whisper_cli (or auto) and restart app."
