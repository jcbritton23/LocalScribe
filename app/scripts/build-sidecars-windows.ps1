param(
  [string]$PythonExe = "",
  [switch]$InstallPyInstaller,
  [switch]$IncludeDeprecatedBackend
)

$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$AppDir = Split-Path -Parent $ScriptDir
$RepoRoot = Split-Path -Parent $AppDir
$DistRoot = Join-Path $AppDir "runtime\sidecars\win-x64"
$WorkRoot = Join-Path $AppDir ".build\pyinstaller\win-x64"
$SpecRoot = Join-Path $AppDir ".build\pyinstaller\spec"

$BackendScript = Join-Path $RepoRoot "packages\llm\server\main.py"
$AttachmentsScript = Join-Path $RepoRoot "packages\attachments\server\main.py"
$BackendDir = Split-Path -Parent $BackendScript
$AttachmentsDir = Split-Path -Parent $AttachmentsScript
$BackendServerDir = Join-Path $RepoRoot "app\server"

function Resolve-Python {
  param([string]$Requested)
  if ($Requested) {
    if (-not (Test-Path $Requested)) {
      throw "Requested Python executable not found: $Requested"
    }
    return (Resolve-Path $Requested).Path
  }

  $candidates = @(
    (Join-Path $AppDir "runtime\python\win-x64\python.exe"),
    (Join-Path $AppDir "runtime\python\win-x64\python\python.exe")
  )
  foreach ($candidate in $candidates) {
    if (Test-Path $candidate) {
      return (Resolve-Path $candidate).Path
    }
  }

  if (Get-Command py -ErrorAction SilentlyContinue) {
    return "py"
  }
  if (Get-Command python -ErrorAction SilentlyContinue) {
    return "python"
  }

  throw "No Python executable found. Provide -PythonExe or stage runtime/python/win-x64."
}

function Invoke-Python {
  param(
    [Parameter(Mandatory = $true)][string]$PythonCmd,
    [Parameter(Mandatory = $true)][string[]]$Args
  )
  if ($PythonCmd -eq "py") {
    & py -3 @Args
  } else {
    & $PythonCmd @Args
  }
  if ($LASTEXITCODE -ne 0) {
    throw "Python command failed: $PythonCmd $($Args -join ' ')"
  }
}

if ($IncludeDeprecatedBackend -and -not (Test-Path $BackendScript)) {
  throw "Missing backend script: $BackendScript"
}
if (-not (Test-Path $AttachmentsScript)) {
  throw "Missing attachments script: $AttachmentsScript"
}

$Py = Resolve-Python -Requested $PythonExe
Write-Host "Using Python: $Py"

if ($InstallPyInstaller) {
  Invoke-Python -PythonCmd $Py -Args @("-m", "pip", "install", "--upgrade", "pip", "setuptools", "wheel", "pyinstaller")
}

# Fail fast with a clear error if PyInstaller is missing.
Invoke-Python -PythonCmd $Py -Args @("-m", "PyInstaller", "--version")

New-Item -ItemType Directory -Path $DistRoot -Force | Out-Null
New-Item -ItemType Directory -Path $WorkRoot -Force | Out-Null
New-Item -ItemType Directory -Path $SpecRoot -Force | Out-Null

$backendDist = Join-Path $DistRoot "backend"
$attachmentsDist = Join-Path $DistRoot "attachments"

if (Test-Path $backendDist) { Remove-Item -Recurse -Force $backendDist }
if (Test-Path $attachmentsDist) { Remove-Item -Recurse -Force $attachmentsDist }

if ($IncludeDeprecatedBackend) {
  Write-Host "Building backend sidecar (onedir)..."
  Invoke-Python -PythonCmd $Py -Args @(
    "-m", "PyInstaller",
    "--noconfirm",
    "--clean",
    "--onedir",
    "--noconsole",
    "--name", "localscribe-backend",
    "--paths", $BackendDir,
    "--paths", $BackendServerDir,
    "--hidden-import", "routes.generate",
    "--hidden-import", "routes.health",
    "--hidden-import", "routes.models",
    "--hidden-import", "huggingface_hub",
    "--hidden-import", "hf_transfer",
    "--add-data", "$BackendServerDir;app\server",
    "--distpath", $backendDist,
    "--workpath", (Join-Path $WorkRoot "backend"),
    "--specpath", $SpecRoot,
    $BackendScript
  )
}

Write-Host "Building attachments sidecar (onedir)..."
Invoke-Python -PythonCmd $Py -Args @(
  "-m", "PyInstaller",
  "--noconfirm",
  "--clean",
  "--onedir",
  "--noconsole",
  "--name", "localscribe-attachments",
  "--paths", $AttachmentsDir,
  "--distpath", $attachmentsDist,
  "--workpath", (Join-Path $WorkRoot "attachments"),
  "--specpath", $SpecRoot,
  $AttachmentsScript
)

$backendExe = Join-Path $backendDist "localscribe-backend\localscribe-backend.exe"
$attachmentsExe = Join-Path $attachmentsDist "localscribe-attachments\localscribe-attachments.exe"

if ($IncludeDeprecatedBackend -and -not (Test-Path $backendExe)) {
  throw "Backend sidecar executable missing after build: $backendExe"
}
if (-not (Test-Path $attachmentsExe)) {
  throw "Attachments sidecar executable missing after build: $attachmentsExe"
}

Write-Host "Built sidecars:"
if ($IncludeDeprecatedBackend) { Write-Host "  - $backendExe" }
Write-Host "  - $attachmentsExe"
