$ErrorActionPreference = "Stop"

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$appRoot = Split-Path -Parent $scriptDir
$viteStarter = Join-Path $scriptDir "run_vite.cmd"
$viteProc = $null

function Stop-PortListeners {
    param(
        [int]$Port
    )
    try {
        $listeners = Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue
        if (-not $listeners) { return }

        $pids = $listeners | Select-Object -ExpandProperty OwningProcess -Unique
        foreach ($pid in $pids) {
            if ($pid -and $pid -gt 0) {
                try {
                    Stop-Process -Id $pid -Force -ErrorAction SilentlyContinue
                } catch {
                    # best-effort
                }
            }
        }
    } catch {
        # best-effort
    }
}

function Test-PortOpen {
    param(
        [string]$TargetHost = "127.0.0.1",
        [int]$Port = 5173
    )
    try {
        $client = New-Object System.Net.Sockets.TcpClient
        $iar = $client.BeginConnect($TargetHost, $Port, $null, $null)
        $ok = $iar.AsyncWaitHandle.WaitOne(300)
        if (-not $ok) { $client.Close(); return $false }
        $client.EndConnect($iar) | Out-Null
        $client.Close()
        return $true
    } catch {
        return $false
    }
}

function Test-ViteModuleEndpoint {
    param(
        [string]$Url = "http://127.0.0.1:5173/src/main.tsx"
    )
    try {
        $response = Invoke-WebRequest -Uri $Url -Method GET -TimeoutSec 3 -UseBasicParsing
        return ($response.StatusCode -ge 200 -and $response.StatusCode -lt 400)
    } catch {
        return $false
    }
}

function Wait-ViteModuleEndpoint {
    param(
        [string]$Url = "http://127.0.0.1:5173/src/main.tsx",
        [int]$TimeoutSeconds = 45
    )
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    while ((Get-Date) -lt $deadline) {
        if (Test-ViteModuleEndpoint -Url $Url) { return $true }
        Start-Sleep -Milliseconds 500
    }
    return $false
}

Push-Location $appRoot
try {
    if (-not (Test-Path $viteStarter)) {
        throw "Missing Vite starter: $viteStarter"
    }

    # Always own the Vite port from this launcher to avoid stale frontend instances
    # from other folders/sessions serving old bundles.
    if (Test-PortOpen -TargetHost "127.0.0.1" -Port 5173) {
        Write-Host "Refreshing existing frontend on 127.0.0.1:5173..." -ForegroundColor DarkCyan
        Stop-PortListeners -Port 5173
        Start-Sleep -Milliseconds 400
    }

    Write-Host "Starting frontend dev server (Vite)..." -ForegroundColor Cyan
    $viteProc = Start-Process -FilePath "cmd.exe" -ArgumentList "/c `"$viteStarter`"" -WorkingDirectory $appRoot -PassThru

    $deadline = (Get-Date).AddSeconds(60)
    while ((Get-Date) -lt $deadline) {
        if (Test-PortOpen -TargetHost "127.0.0.1" -Port 5173) { break }
        Start-Sleep -Milliseconds 400
    }

    if (-not (Test-PortOpen -TargetHost "127.0.0.1" -Port 5173)) {
        throw "Vite failed to open on http://127.0.0.1:5173"
    }

    # Validate that Vite can actually serve transformed modules (not just index.html).
    # Allow extra warm-up time on cold starts instead of failing immediately.
    if (-not (Wait-ViteModuleEndpoint -TimeoutSeconds 45)) {
        Write-Host "Vite module endpoint stalled; restarting frontend once..." -ForegroundColor Yellow
        if ($viteProc -and -not $viteProc.HasExited) {
            Stop-Process -Id $viteProc.Id -Force -ErrorAction SilentlyContinue
            Start-Sleep -Milliseconds 400
        }
        Stop-PortListeners -Port 5173
        Start-Sleep -Milliseconds 500
        $viteProc = Start-Process -FilePath "cmd.exe" -ArgumentList "/c `"$viteStarter`"" -WorkingDirectory $appRoot -PassThru

        $deadline2 = (Get-Date).AddSeconds(60)
        while ((Get-Date) -lt $deadline2) {
            if (Test-PortOpen -TargetHost "127.0.0.1" -Port 5173) { break }
            Start-Sleep -Milliseconds 400
        }
        if (-not (Test-PortOpen -TargetHost "127.0.0.1" -Port 5173)) {
            throw "Vite restart failed to open on http://127.0.0.1:5173"
        }
        if (-not (Wait-ViteModuleEndpoint -TimeoutSeconds 45)) {
            throw "Vite is reachable but /src/main.tsx is still not responding."
        }
    }

    # Keep existing dev entrypoint so packaging/config selection stays consistent.
    node scripts/run-tauri.mjs dev --target-os=win32
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
finally {
    if ($viteProc -and -not $viteProc.HasExited) {
        Stop-Process -Id $viteProc.Id -Force -ErrorAction SilentlyContinue
    }
    Pop-Location
}
