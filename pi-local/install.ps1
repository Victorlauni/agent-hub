<#
.SYNOPSIS
    Installs or updates the lean ~/.pi/local profile and CLI shims from agent-hub/pi-local.
    Preserves existing local sessions/, telemetry/, runtime/, and ~/.pi/agent/.
#>
param(
    [switch]$ReuseExistingOllamaPlugin,
    [switch]$TuneOllama
)

$ErrorActionPreference = "Stop"

$srcRoot = $PSScriptRoot
$dstRoot = Join-Path $env:USERPROFILE ".pi\local"
$binDir = Join-Path $env:USERPROFILE ".local\bin"

New-Item -ItemType Directory -Force -Path $dstRoot,
    (Join-Path $dstRoot "extensions"),
    (Join-Path $dstRoot "prompts"),
    (Join-Path $dstRoot "tools"),
    (Join-Path $dstRoot "ollama"),
    $binDir | Out-Null

# Copy tracked config, rules, extension, prompts, tools, and ollama scripts
Copy-Item -Force (Join-Path $srcRoot "AGENTS.md") (Join-Path $dstRoot "AGENTS.md")
Copy-Item -Force (Join-Path $srcRoot "extensions\*.ts") (Join-Path $dstRoot "extensions\")
Copy-Item -Force (Join-Path $srcRoot "prompts\*.md") (Join-Path $dstRoot "prompts\")
Copy-Item -Force (Join-Path $srcRoot "tools\*.mjs") (Join-Path $dstRoot "tools\")
Copy-Item -Force (Join-Path $srcRoot "ollama\*") (Join-Path $dstRoot "ollama\")
Copy-Item -Force (Join-Path $srcRoot "bin\*.cmd") $binDir

# Write settings.json; optionally reuse an already-installed @ollama/pi from ~/.pi/agent
$settingsRaw = Get-Content -Raw (Join-Path $srcRoot "settings.json")
$existingOllamaPkg = Join-Path $env:USERPROFILE ".pi\agent\npm\node_modules\@ollama\pi"
if ($ReuseExistingOllamaPlugin -or (Test-Path $existingOllamaPkg)) {
    $normPkg = ($existingOllamaPkg -replace '\\', '/')
    $settingsObj = $settingsRaw | ConvertFrom-Json
    $settingsObj.packages = @($normPkg)
    $settingsObj | ConvertTo-Json -Depth 10 | Set-Content -Encoding UTF8 (Join-Path $dstRoot "settings.json")
    Write-Host "Configured settings.json to reuse local @ollama/pi at $normPkg"
} else {
    Set-Content -Encoding UTF8 (Join-Path $dstRoot "settings.json") $settingsRaw
    Write-Host "Configured settings.json with npm:@ollama/pi (Pi will install on first launch)"
}

if ($TuneOllama) {
    & (Join-Path $dstRoot "ollama\tune-ollama.ps1")
}

Write-Host "Installed pi-local profile to $dstRoot and shims to $binDir"
Write-Host "Try: pi-local --help   |   pi-session eval"
