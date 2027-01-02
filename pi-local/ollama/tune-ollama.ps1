<#
.SYNOPSIS
    Configures Ollama environment variables for RTX 4070 Ti (12 GB VRAM) with a <=90% GPU memory cap,
    restarts Ollama, and creates the tuned qwen3.5-code:9b model tag.
#>
param(
    [int]$ReserveMiB = 1536,       # ~12.5% of 12282 MiB -> keeps GPU VRAM <= ~88-90% for OS stability
    [int]$ContextLength = 131072,
    [string]$KvCacheType = "q8_0",
    [switch]$SkipRestart,
    [switch]$SkipModelCreate
)

$ErrorActionPreference = "Stop"

$overheadBytes = [int64]$ReserveMiB * 1024 * 1024
$vars = [ordered]@{
    "OLLAMA_FLASH_ATTENTION"   = "1"
    "OLLAMA_KV_CACHE_TYPE"     = $KvCacheType
    "OLLAMA_GPU_OVERHEAD"      = "$overheadBytes"
    "LLAMA_ARG_FIT"            = "on"
    "LLAMA_ARG_FIT_TARGET"     = "$ReserveMiB"
    "OLLAMA_NUM_PARALLEL"      = "1"
    "OLLAMA_MAX_LOADED_MODELS" = "1"
    "OLLAMA_CONTEXT_LENGTH"    = "$ContextLength"
    "OLLAMA_KEEP_ALIVE"        = "15m"
}

Write-Host "Applying Ollama User environment variables (ReserveMiB=$ReserveMiB, Context=$ContextLength, KV=$KvCacheType)..."
foreach ($kv in $vars.GetEnumerator()) {
    [Environment]::SetEnvironmentVariable($kv.Key, $kv.Value, "User")
    Set-Item -Path "Env:$($kv.Key)" -Value $kv.Value
    Write-Host ("  {0} = {1}" -f $kv.Key, $kv.Value)
}

if (-not $SkipRestart) {
    Write-Host "Restarting Ollama so new settings take effect..."
    Get-Process -Name "ollama", "ollama app" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
    Start-Sleep -Seconds 2

    $ollamaApp = "$env:LOCALAPPDATA\Programs\Ollama\ollama app.exe"
    $ollamaCli = "$env:LOCALAPPDATA\Programs\Ollama\ollama.exe"
    if (Test-Path $ollamaApp) {
        Start-Process -FilePath $ollamaApp
    } elseif (Test-Path $ollamaCli) {
        Start-Process -FilePath $ollamaCli -ArgumentList "serve" -WindowStyle Hidden
    } else {
        throw "Ollama executable not found."
    }

    # Wait for server to become ready
    $ready = $false
    for ($i = 0; $i -lt 20; $i++) {
        Start-Sleep -Milliseconds 500
        try {
            $resp = Invoke-RestMethod -Uri "http://127.0.0.1:11434/api/tags" -TimeoutSec 2
            if ($resp) { $ready = $true; break }
        } catch {}
    }
    if (-not $ready) {
        throw "Ollama did not become ready on http://127.0.0.1:11434 within 10s."
    }
    Write-Host "Ollama is up."
}

if (-not $SkipModelCreate) {
    $modelfile = Join-Path $PSScriptRoot "Modelfile.qwen3.5-9b-code"
    Write-Host "Creating tuned model tag qwen3.5-code:9b from $modelfile ..."
    & ollama create qwen3.5-code:9b -f $modelfile
    if ($LASTEXITCODE -ne 0) {
        throw "ollama create failed with exit code $LASTEXITCODE"
    }
}

Write-Host "`n--- Verification ---"
& ollama show qwen3.5-code:9b
Write-Host "`n--- GPU Check ---"
& nvidia-smi --query-gpu=name,memory.used,memory.total,memory.free,utilization.gpu --format=csv
