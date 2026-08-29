# dsh-expert installer for Windows (PowerShell).
# Copies the four expert packages into a deepseek-harness checkout and prints
# the exact commands to finish the install. Refuses to overwrite existing
# expert packages.
#
# Usage:
#   powershell -ExecutionPolicy Bypass -File install.ps1 -Harness C:\path\to\deepseek-harness

param(
  [Parameter(Mandatory = $true)]
  [string]$Harness
)

$ErrorActionPreference = 'Stop'
$Repo = Split-Path -Parent $MyInvocation.MyCommand.Path

if (-not (Test-Path (Join-Path $Harness 'pnpm-workspace.yaml'))) {
  throw "`$Harness does not look like a deepseek-harness checkout (no pnpm-workspace.yaml at $Harness)"
}

$Pairs = @(
  @('packages\expert\expert', 'packages\expert\expert'),
  @('packages\expert\tool-expert', 'packages\expert\tool-expert'),
  @('packages\expert\expert-bundle', 'packages\expert\expert-bundle'),
  @('packages\client\ui-expert', 'packages\client\ui-expert')
)

foreach ($Pair in $Pairs) {
  $Source = Join-Path $Repo $Pair[0]
  $Target = Join-Path $Harness $Pair[1]
  if (Test-Path $Target) {
    throw "Refusing to overwrite existing $Target - remove it first, or merge manually."
  }
  Copy-Item -Recurse -Force $Source $Target
  Write-Host "copied $($Pair[0]) -> $($Pair[1])"
}

Write-Host ''
Write-Host 'Next steps:'
Write-Host '  cd <your harness>'
Write-Host '  pnpm install'
Write-Host '  pnpm dsh plugin --profile <name> add @deepseek-ai/dsh-expert-bundle'
Write-Host '  pnpm dsh --profile <name>'
Write-Host ''
Write-Host 'Then mount the model tools in your agent preset cordis.yml:'
Write-Host '  - id: tool-expert'
Write-Host "    name: '@deepseek-ai/dsh-tool-expert'"
Write-Host '    config:'
Write-Host '      provider: spawn'
