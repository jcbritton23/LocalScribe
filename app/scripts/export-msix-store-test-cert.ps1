param(
  [string]$Publisher = "CN=REPLACE-WITH-YOUR-PUBLISHER-ID",
  [string]$OutputDir = "$env:USERPROFILE\Documents\LocalScribe_MSIX_TestSigning",
  [string]$BaseName = "LocalScribe.StoreAligned.Test"
)

$ErrorActionPreference = "Stop"

New-Item -ItemType Directory -Force -Path $OutputDir | Out-Null

$existing = Get-ChildItem Cert:\CurrentUser\My |
  Where-Object { $_.Subject -eq $Publisher } |
  Sort-Object NotAfter -Descending |
  Select-Object -First 1

if (-not $existing) {
  $existing = New-SelfSignedCertificate `
    -Type Custom `
    -Subject $Publisher `
    -KeyUsage DigitalSignature `
    -FriendlyName "LocalScribe MSIX Test (Store-aligned)" `
    -CertStoreLocation "Cert:\CurrentUser\My" `
    -TextExtension @("2.5.29.37={text}1.3.6.1.5.5.7.3.3")
}

$cerPath = Join-Path $OutputDir "$BaseName.cer"
$pfxPath = Join-Path $OutputDir "$BaseName.pfx"

Export-Certificate -Cert $existing -FilePath $cerPath -Force | Out-Null

$trusted = Get-ChildItem Cert:\CurrentUser\TrustedPeople |
  Where-Object { $_.Thumbprint -eq $existing.Thumbprint } |
  Select-Object -First 1

if (-not $trusted) {
  Import-Certificate -FilePath $cerPath -CertStoreLocation "Cert:\CurrentUser\TrustedPeople" | Out-Null
}

$password = Read-Host "Enter password to protect exported PFX" -AsSecureString
Export-PfxCertificate -Cert $existing -FilePath $pfxPath -Password $password -Force | Out-Null

Write-Host "Created Store-aligned local MSIX test certificate."
Write-Host "Subject: $($existing.Subject)"
Write-Host "Thumbprint: $($existing.Thumbprint)"
Write-Host "CER: $cerPath"
Write-Host "PFX: $pfxPath"
