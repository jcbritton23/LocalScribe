param(
  [string]$PythonRoot = "",
  [switch]$InstallDeps,
  [switch]$PruneOnly
)

$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$AppDir = Split-Path -Parent $ScriptDir
$RepoRoot = Split-Path -Parent $AppDir
$OutDir = Join-Path $AppDir "runtime\python\win-x64"
$ReqMain = Join-Path $RepoRoot "packages\attachments\server\requirements.txt"
$ReqRag = Join-Path $RepoRoot "packages\attachments\server\requirements-rag.txt"
$OneGiB = [double](1024 * 1024 * 1024)

function Get-RuntimeStats {
  param([Parameter(Mandatory = $true)][string]$Root)
  if (-not (Test-Path $Root)) {
    return [PSCustomObject]@{
      Files = 0
      Bytes = 0
      SizeGiB = 0.0
    }
  }
  $stats = Get-ChildItem -Path $Root -Recurse -File -Force -ErrorAction SilentlyContinue | Measure-Object -Property Length -Sum
  $sumBytes = 0
  if ($null -ne $stats.Sum) {
    $sumBytes = $stats.Sum
  }
  $bytes = [double]$sumBytes
  return [PSCustomObject]@{
    Files = [int]$stats.Count
    Bytes = [int64]$bytes
    SizeGiB = [math]::Round(($bytes / $OneGiB), 3)
  }
}

function Write-RuntimeStats {
  param(
    [Parameter(Mandatory = $true)][string]$Label,
    [Parameter(Mandatory = $true)]$Stats
  )
  Write-Host ("{0}: files={1:N0} size={2} GiB" -f $Label, $Stats.Files, $Stats.SizeGiB)
}

function Remove-RuntimeJunk {
  param([Parameter(Mandatory = $true)][string]$Root)

  $removedDirs = 0
  $removedFiles = 0

  $fixedDirs = @(
    "Doc",
    "share\doc",
    "share\man",
    "Lib\test",
    "Lib\tkinter\test"
  )

  foreach ($relativeDir in $fixedDirs) {
    $absoluteDir = Join-Path $Root $relativeDir
    if (Test-Path $absoluteDir) {
      Remove-Item -Path $absoluteDir -Recurse -Force -ErrorAction SilentlyContinue
      $removedDirs++
    }
  }

  $cacheDirs = Get-ChildItem -Path $Root -Recurse -Directory -Force -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -eq "__pycache__" }
  foreach ($dir in ($cacheDirs | Sort-Object { $_.FullName.Length } -Descending)) {
    Remove-Item -Path $dir.FullName -Recurse -Force -ErrorAction SilentlyContinue
    $removedDirs++
  }

  $pycFiles = Get-ChildItem -Path $Root -Recurse -File -Include *.pyc, *.pyo -Force -ErrorAction SilentlyContinue
  foreach ($file in $pycFiles) {
    Remove-Item -Path $file.FullName -Force -ErrorAction SilentlyContinue
    $removedFiles++
  }

  $sitePackages = Join-Path $Root "Lib\site-packages"
  if (Test-Path $sitePackages) {
    $testLikeDirs = Get-ChildItem -Path $sitePackages -Recurse -Directory -Force -ErrorAction SilentlyContinue |
      Where-Object { $_.Name -in @("test", "tests", "testing") -or $_.Name -like "~*" }
    foreach ($dir in ($testLikeDirs | Sort-Object { $_.FullName.Length } -Descending)) {
      Remove-Item -Path $dir.FullName -Recurse -Force -ErrorAction SilentlyContinue
      $removedDirs++
    }
  }

  return [PSCustomObject]@{
    RemovedDirs = $removedDirs
    RemovedFiles = $removedFiles
  }
}

if ($PruneOnly) {
  if (-not (Test-Path $OutDir)) {
    throw "Runtime output directory not found for prune-only mode: $OutDir"
  }
  Write-Host "Prune-only mode enabled for $OutDir"
} else {
  if (-not $PythonRoot) {
    $PythonRoot = $env:LOCALSCRIBE_PYTHON_SOURCE_ROOT
  }
  if (-not $PythonRoot) {
    throw "PythonRoot is required unless -PruneOnly is used. Pass -PythonRoot or set LOCALSCRIBE_PYTHON_SOURCE_ROOT."
  }
  if (-not (Test-Path $PythonRoot)) {
    throw "Python root does not exist: $PythonRoot"
  }

  $pythonRootFull = [System.IO.Path]::GetFullPath($PythonRoot).TrimEnd('\')
  $outDirFull = [System.IO.Path]::GetFullPath($OutDir).TrimEnd('\')
  if ($pythonRootFull -eq $outDirFull) {
    throw "PythonRoot resolves to runtime output path ($outDirFull). Use a separate source path to avoid wiping the staged runtime."
  }

  $pythonExeDirect = Join-Path $PythonRoot "python.exe"
  $pythonExeNested = Join-Path $PythonRoot "python\python.exe"
  if (-not (Test-Path $pythonExeDirect) -and -not (Test-Path $pythonExeNested)) {
    throw "Expected python.exe not found under $PythonRoot (tried root and root\python\python.exe)"
  }

  if (Test-Path $OutDir) {
    Remove-Item -Recurse -Force $OutDir
  }
  New-Item -ItemType Directory -Path $OutDir -Force | Out-Null

  Copy-Item -Path (Join-Path $PythonRoot '*') -Destination $OutDir -Recurse -Force

  Write-Host "Staged Python runtime -> $OutDir"
  Write-RuntimeStats -Label "Runtime snapshot (post-copy)" -Stats (Get-RuntimeStats -Root $OutDir)

  if ($InstallDeps) {
    $pythonExe = Join-Path $OutDir "python.exe"
    if (-not (Test-Path $pythonExe)) {
      $pythonExe = Join-Path $OutDir "python\python.exe"
    }
    if (-not (Test-Path $pythonExe)) {
      throw "Staged runtime is missing python.exe under $OutDir"
    }
    if (-not (Test-Path $ReqMain) -or -not (Test-Path $ReqRag)) {
      throw "Requirements files missing under packages\attachments\server"
    }

    & $pythonExe -m ensurepip --upgrade | Out-Null
    & $pythonExe -m pip install --upgrade pip setuptools wheel
    if ($LASTEXITCODE -ne 0) { throw "pip bootstrap failed" }

    & $pythonExe -m pip install -r $ReqMain
    if ($LASTEXITCODE -ne 0) { throw "Failed installing $ReqMain" }

    & $pythonExe -m pip install -r $ReqRag
    if ($LASTEXITCODE -ne 0) { throw "Failed installing $ReqRag" }

    Write-Host "Installed sidecar dependencies into bundled runtime."
  }
}

$prePrune = Get-RuntimeStats -Root $OutDir
$prune = Remove-RuntimeJunk -Root $OutDir
$postPrune = Get-RuntimeStats -Root $OutDir
$savedGiB = [math]::Round(($prePrune.SizeGiB - $postPrune.SizeGiB), 3)
Write-Host ("Pruned runtime junk: removed_dirs={0} removed_files={1}" -f $prune.RemovedDirs, $prune.RemovedFiles)
Write-RuntimeStats -Label "Runtime snapshot (post-prune)" -Stats $postPrune
Write-Host ("Runtime reduction: {0} GiB ({1:N0} files removed)" -f $savedGiB, ($prePrune.Files - $postPrune.Files))
