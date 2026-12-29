# Wrapper: delegate to repo-root scripts/start_windows.ps1 so callers in localscribe/ continue to work

param(
    [string]$PythonExe,
    [string]$BindHost = "127.0.0.1",
    [int]$Port = 43319
)

$ErrorActionPreference = 'Stop'

$here = Split-Path -Parent $MyInvocation.MyCommand.Path
# Go up three levels to the repository root (dev), then into scripts/
$repoRoot = Split-Path -Parent (Split-Path -Parent (Split-Path -Parent $here))
$rootLauncher = Join-Path $repoRoot "scripts/start_windows.ps1"

if (-not (Test-Path $rootLauncher)) {
    Write-Error "Root launcher not found at $rootLauncher"
    exit 1
}

Write-Host "Delegating to $rootLauncher" -ForegroundColor Cyan

# Forward parameters (rename BindHost for underlying script)
$argsDict = @{}
if ($PSBoundParameters.ContainsKey('PythonExe')) { $argsDict['PythonExe'] = $PythonExe }
if ($PSBoundParameters.ContainsKey('BindHost')) { $argsDict['BindHost'] = $BindHost }
if ($PSBoundParameters.ContainsKey('Port')) { $argsDict['Port'] = $Port }
& $rootLauncher @argsDict

