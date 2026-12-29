param(
  [string]$ReleaseDir = "$PSScriptRoot\..\src-tauri\target\release",
  [string]$OutputDir = "C:\lsmsix\out",
  [string]$StagingDir = "C:\lsmsix\stage",
  [string]$PackageName = "REPLACE-WITH-YOUR-PACKAGE-NAME",
  [string]$Publisher = "CN=REPLACE-WITH-YOUR-PUBLISHER-ID",
  [string]$Version = "1.1.0.0",
  [string]$Executable = "localscribe-app.exe",
  [string]$LogoPath = "$PSScriptRoot\..\src-tauri\icons\icon-master-1024.png",
  [string]$CertPath = "",
  [switch]$PromptForPassword
)

$ErrorActionPreference = "Stop"

function Get-WindowsKitToolPath {
  param(
    [Parameter(Mandatory = $true)]
    [string]$ToolName
  )

  $roots = @(
    "C:\Program Files (x86)\Windows Kits\10\bin",
    "C:\Program Files\Windows Kits\10\bin"
  ) | Where-Object { Test-Path $_ }

  foreach ($root in $roots) {
    $match = Get-ChildItem -Path $root -Directory -ErrorAction SilentlyContinue |
      Sort-Object Name -Descending |
      ForEach-Object {
        $candidate = Join-Path $_.FullName "x64\$ToolName"
        if (Test-Path $candidate) { $candidate }
      } |
      Select-Object -First 1
    if ($match) {
      return $match
    }
  }

  throw "$ToolName not found in Windows SDK bin directories."
}

function Get-VisualStudioToolPath {
  param(
    [Parameter(Mandatory = $true)]
    [string]$ToolName
  )

  $roots = @(
    "C:\Program Files\Microsoft Visual Studio",
    "C:\Program Files (x86)\Microsoft Visual Studio"
  ) | Where-Object { Test-Path $_ }

  foreach ($root in $roots) {
    $match = Get-ChildItem -Path $root -Recurse -File -Filter $ToolName -ErrorAction SilentlyContinue |
      Sort-Object FullName -Descending |
      Select-Object -First 1
    if ($match) {
      return $match.FullName
    }
  }

  return $null
}

function Set-OptionalGuiSubsystem {
  param(
    [Parameter(Mandatory = $true)]
    [string]$ExecutablePath
  )

  if (-not (Test-Path $ExecutablePath)) {
    return
  }

  $editbinPath = Get-VisualStudioToolPath -ToolName "editbin.exe"
  if (-not $editbinPath) {
    Write-Warning "editbin.exe not found; skipping GUI subsystem patch for $ExecutablePath"
    return
  }

  & $editbinPath /SUBSYSTEM:WINDOWS $ExecutablePath | Out-Null
  if ($LASTEXITCODE -ne 0) {
    throw "editbin failed for $ExecutablePath with exit code $LASTEXITCODE"
  }
}

$makeAppxPath = Get-WindowsKitToolPath -ToolName "makeappx.exe"
$signToolPath = Get-WindowsKitToolPath -ToolName "signtool.exe"

$resolvedReleaseDir = (Resolve-Path $ReleaseDir).Path
New-Item -ItemType Directory -Force -Path $OutputDir | Out-Null
if (Test-Path $StagingDir) {
  Remove-Item -Recurse -Force $StagingDir
}
New-Item -ItemType Directory -Force -Path $StagingDir | Out-Null

$resolvedExecutablePath = Join-Path $resolvedReleaseDir $Executable
if (-not (Test-Path $resolvedExecutablePath)) {
  throw "Executable not found: $resolvedExecutablePath"
}

# Stage only the actual shipped runtime layout. Packaging the full target\release
# directory pulls in build intermediates, installers, and cross-platform artifacts.
Copy-Item -LiteralPath $resolvedExecutablePath -Destination (Join-Path $StagingDir $Executable) -Force

$upDir = Join-Path $resolvedReleaseDir "_up_"
if (Test-Path $upDir) {
  Copy-Item -LiteralPath $upDir -Destination (Join-Path $StagingDir "_up_") -Recurse -Force
}

# Repo-root legal/dependency docs are user-visible in the Help modal but are not
# guaranteed to exist in the no-bundle release layout we stage from here. Copy them
# explicitly into the MSIX package root so resolveResource('<name>') can open them.
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$packageDocNames = @("LICENSE", "NOTICE", "LICENSES.md", "DEPENDENCIES.md")
foreach ($docName in $packageDocNames) {
  $docSource = Join-Path $repoRoot $docName
  if (Test-Path $docSource) {
    Copy-Item -LiteralPath $docSource -Destination (Join-Path $StagingDir $docName) -Force
  } else {
    Write-Warning "Package document missing from repo root and will not be included: $docSource"
  }
}

$stagedUpDir = Join-Path $StagingDir "_up_"
if (Test-Path $stagedUpDir) {
  $pruneDirs = @(
    "_up_",
    "bin\ffmpeg\mac-arm64",
    "bin\ffmpeg\mac-x64",
    "bin\ffmpeg\mac-universal",
    "bin\whispercpp\mac-arm64",
    "bin\whispercpp\mac-x64",
    "bin\whispercpp\mac-universal",
    "llama\mac-arm64-metal",
    "llama\mac-x64-metal",
    "llama\mac-universal",
    "qpdf\mac-arm64",
    "qpdf\mac-x64",
    "runtime\sidecars\mac-arm64",
    "runtime\sidecars\mac-x64",
    "runtime\sidecars\win-x64\backend",
    "runtime\sidecars\win-x64\app_data"
  )

  foreach ($relative in $pruneDirs) {
    $target = Join-Path $stagedUpDir $relative
    if (Test-Path $target) {
      Remove-Item -Recurse -Force $target
    }
  }

  Get-ChildItem -Path $stagedUpDir -Recurse -File -Include *.log,*.err,.gitkeep,*repro.log* | ForEach-Object {
    Remove-Item -Force $_.FullName
  }

  Get-ChildItem -Path $stagedUpDir -Recurse -Directory -Filter "__pycache__" | ForEach-Object {
    Remove-Item -Recurse -Force $_.FullName
  }

  # MSIX is OPC-based; [Content_Types].xml, _rels dirs, and .rels files are reserved.
  # MakeAppx also rejects '+' in file names. Strip all of these from the payload.
  Get-ChildItem -Path $stagedUpDir -Recurse -Directory -Filter "_rels" | ForEach-Object {
    Remove-Item -LiteralPath $_.FullName -Recurse -Force
  }
  Get-ChildItem -Path $stagedUpDir -Recurse -File | Where-Object {
    $_.Name -eq "[Content_Types].xml" -or
    $_.Name -like "*.rels" -or
    $_.Name -like "GMT+*" -or
    $_.Name -like "GMT-*"
  } | ForEach-Object {
    Remove-Item -LiteralPath $_.FullName -Force
  }
}

$stagedLlamaServerPath = Join-Path $stagedUpDir "llama\win-x64-vulkan\llama-server.exe"
Set-OptionalGuiSubsystem -ExecutablePath $stagedLlamaServerPath

$manifestPath = Join-Path $StagingDir "AppxManifest.xml"
$legacyManifestPath = Join-Path $StagingDir "appxmanifest.xml"
if (Test-Path $manifestPath) {
  Remove-Item -Force $manifestPath
}
if (Test-Path $legacyManifestPath) {
  Remove-Item -Force $legacyManifestPath
}
if (Test-Path (Join-Path $StagingDir "Assets")) {
  Remove-Item -Recurse -Force (Join-Path $StagingDir "Assets")
}

$assetsDir = Join-Path $StagingDir "Assets"
New-Item -ItemType Directory -Force -Path $assetsDir | Out-Null
Copy-Item -Path (Join-Path $PSScriptRoot "..\windows-msix\Assets\*") -Destination $assetsDir -Recurse -Force

$manifestXml = @"
<?xml version="1.0" encoding="utf-8"?>
<Package
  xmlns="http://schemas.microsoft.com/appx/manifest/foundation/windows10"
  xmlns:uap="http://schemas.microsoft.com/appx/manifest/uap/windows10"
  xmlns:uap10="http://schemas.microsoft.com/appx/manifest/uap/windows10/10"
  xmlns:desktop6="http://schemas.microsoft.com/appx/manifest/desktop/windows10/6"
  xmlns:rescap="http://schemas.microsoft.com/appx/manifest/foundation/windows10/restrictedcapabilities"
  IgnorableNamespaces="uap uap10 desktop6 rescap">
  <Identity
    Name="$PackageName"
    Publisher="$Publisher"
    Version="$Version" />
  <Properties>
    <DisplayName>LocalScribe</DisplayName>
    <PublisherDisplayName>REPLACE-WITH-YOUR-NAME</PublisherDisplayName>
    <Description>LocalScribe</Description>
    <Logo>Assets\StoreLogo.png</Logo>
  </Properties>
  <Dependencies>
    <TargetDeviceFamily Name="Windows.Desktop" MinVersion="10.0.19041.0" MaxVersionTested="10.0.26100.0" />
  </Dependencies>
  <Resources>
    <Resource Language="en-us"/>
  </Resources>
  <Applications>
    <Application
      Id="LocalScribe"
      Executable="$Executable"
      EntryPoint="Windows.FullTrustApplication"
      uap10:RuntimeBehavior="packagedClassicApp"
      uap10:TrustLevel="mediumIL">
      <uap:VisualElements
        DisplayName="LocalScribe"
        Description="LocalScribe"
        BackgroundColor="#FFF5D0"
        Square150x150Logo="Assets\Square150x150Logo.png"
        Square44x44Logo="Assets\Square44x44Logo.png">
        <uap:DefaultTile Wide310x150Logo="Assets\Wide310x150Logo.png" />
      </uap:VisualElements>
    </Application>
  </Applications>
  <Extensions>
    <Extension Category="windows.publisherCacheFolders">
      <PublisherCacheFolders>
        <Folder Name="LocalScribe" />
      </PublisherCacheFolders>
    </Extension>
  </Extensions>
  <Capabilities>
    <rescap:Capability Name="runFullTrust" />
  </Capabilities>
</Package>
"@
Set-Content -Path $manifestPath -Value $manifestXml -Encoding UTF8

$outputMsix = Join-Path $OutputDir "LocalScribe-$Version.msix"
if (Test-Path $outputMsix) {
  Remove-Item -Force $outputMsix
}

if ($CertPath) {
  if (-not (Test-Path $CertPath)) {
    throw "Certificate file not found: $CertPath"
  }
}

$makeAppxArgs = @(
  "pack",
  "/d", $StagingDir,
  "/p", $outputMsix,
  "/o",
  "/nv"
)

& $makeAppxPath @makeAppxArgs
if ($LASTEXITCODE -ne 0) {
  throw "makeappx failed with exit code $LASTEXITCODE"
}

if ($CertPath) {
  $resolvedCertPath = (Resolve-Path $CertPath).Path
  $plain = $null
  if ($PromptForPassword) {
    $secure = Read-Host "Enter PFX password for MSIX signing" -AsSecureString
    $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    try {
      $plain = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
    } finally {
      [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
    }
  }

  $signToolArgs = @(
    "sign",
    "/fd", "SHA256",
    "/f", $resolvedCertPath
  )
  if ($plain) {
    $signToolArgs += @("/p", $plain)
  }
  $signToolArgs += @(
    "/tr", "http://timestamp.digicert.com",
    "/td", "SHA256",
    $outputMsix
  )

  & $signToolPath @signToolArgs
  if ($LASTEXITCODE -ne 0) {
    throw "signtool failed with exit code $LASTEXITCODE"
  }
}

if (-not (Test-Path $outputMsix)) {
  throw "MSIX output not found: $outputMsix"
}

Write-Host "Built local MSIX:"
Write-Host $outputMsix
