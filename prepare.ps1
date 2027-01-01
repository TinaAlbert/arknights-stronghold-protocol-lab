[CmdletBinding()]
param(
    [switch]$Offline,
    [switch]$TestUpstream,
    [switch]$Research,
    [switch]$Activate,
    [ValidatePattern('^[0-9a-fA-F]{64}$')][string]$Restore
)
$ErrorActionPreference = 'Stop'
if ($Restore -and (-not $Activate -or $TestUpstream)) {
    throw 'Use -Restore <sha256> with -Activate and without -TestUpstream.'
}
if (-not (Get-Command uv -ErrorAction SilentlyContinue)) {
    throw 'uv is required. Install uv, add it to PATH and open a new terminal.'
}
$oldEnvironment = $env:UV_PROJECT_ENVIRONMENT
Push-Location -LiteralPath $PSScriptRoot
try {
    $localEnvironment = Join-Path $PSScriptRoot '.venv'
    $existing = Get-Item -LiteralPath $localEnvironment -Force -ErrorAction SilentlyContinue
    if ($existing -and ($existing.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'Refusing a linked .venv. Use a standalone project environment.'
    }
    $env:UV_PROJECT_ENVIRONMENT = $localEnvironment
    $syncArgs = @('sync', '--project', $PSScriptRoot, '--frozen')
    $runArgs = @('run', '--project', $PSScriptRoot, '--no-sync')
    $scriptArgs = @()
    if ($Offline) {
        $syncArgs += '--offline'
        $runArgs += '--offline'
        $scriptArgs += '--offline'
    }
    if ($Activate) { $scriptArgs += '--activate' }
    if ($Restore) { $scriptArgs += @('--restore', $Restore) }
    & uv @syncArgs
    if ($LASTEXITCODE -ne 0) {
        throw 'Python sync failed. Check Python 3.12 and the uv cache when running offline.'
    }
    if (-not ($Restore -and $Research)) {
        $normalArgs = $scriptArgs
        if ($TestUpstream) { $normalArgs += '--test-upstream' }
        & uv @runArgs python -X utf8 (Join-Path $PSScriptRoot 'tools/bootstrap.py') @normalArgs
        if ($LASTEXITCODE -ne 0) { throw 'Base engine preparation failed.' }
    }
    if ($Research) {
        & uv @runArgs python -X utf8 (Join-Path $PSScriptRoot 'tools/build_research.py') @scriptArgs
        if ($LASTEXITCODE -ne 0) { throw 'Research engine preparation failed.' }
    }
} finally {
    $env:UV_PROJECT_ENVIRONMENT = $oldEnvironment
    Pop-Location
}
