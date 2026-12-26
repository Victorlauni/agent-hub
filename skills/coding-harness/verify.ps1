param(
  [string]$Repo = ".",
  [string]$Crate = "",
  [switch]$SkipFmt,
  [switch]$SkipClippy,
  [switch]$SkipTest
)

$ErrorActionPreference = "Stop"
Push-Location $Repo
try {
  $failed = $false
  if (-not $SkipFmt) {
    Write-Host "==> cargo fmt --all -- --check"
    cargo fmt --all -- --check
    if ($LASTEXITCODE -ne 0) { $failed = $true }
  }
  if (-not $SkipClippy) {
    $args = @("clippy")
    if ($Crate) { $args += @("-p", $Crate) }
    $args += @("--all-targets", "--", "-D", "warnings")
    Write-Host "==> cargo $($args -join ' ')"
    cargo @args
    if ($LASTEXITCODE -ne 0) { $failed = $true }
  }
  if (-not $SkipTest) {
    $args = @("test")
    if ($Crate) { $args += @("-p", $Crate) }
    Write-Host "==> cargo $($args -join ' ')"
    cargo @args
    if ($LASTEXITCODE -ne 0) { $failed = $true }
  }
  if ($failed) { exit 1 }
  Write-Host "All checks passed."
} finally {
  Pop-Location
}
