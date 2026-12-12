# Pack smoke for PowerShell 7 (pwsh) and Windows PowerShell 5.1. Run by scripts/pack-smoke.mjs
# with the installed shim first on PATH, AI4SNOW_HOME on an empty folder and
# AI4SNOW_EXPECT_VERSION set. On Windows it runs each check through the .ps1 shim
# (plain "ai-4-snow") and then through the .cmd shim explicitly.
$ErrorActionPreference = 'Continue'
$shell = if ($PSVersionTable.PSEdition -eq 'Core') { 'pwsh' } else { 'powershell' }
$v = $env:AI4SNOW_EXPECT_VERSION

function Fail([string]$message) {
  [Console]::Error.WriteLine("pack smoke ($shell): $message")
  exit 1
}

$shims = @('ai-4-snow')
if ($env:OS -eq 'Windows_NT') { $shims += 'ai-4-snow.cmd' }

foreach ($shim in $shims) {
  $out = & $shim --version
  if ($LASTEXITCODE -ne 0) { Fail "$shim --version exited $LASTEXITCODE" }
  if ("$out" -ne $v) { Fail "$shim --version printed '$out', expected '$v'" }

  $out = (& $shim --help) -join "`n"
  if ($LASTEXITCODE -ne 0) { Fail "$shim --help exited $LASTEXITCODE" }
  if (-not $out.Contains('ai-4-snow guide')) { Fail "$shim --help lacks the command list" }

  $out = @(& $shim guide)
  if ($LASTEXITCODE -ne 0) { Fail "$shim guide exited $LASTEXITCODE" }
  if ($out[0] -ne "<!-- ai-4-snow v$v -->") { Fail "$shim guide starts with '$($out[0])'" }

  $out = & $shim instances
  if ($LASTEXITCODE -ne 0) { Fail "$shim instances exited $LASTEXITCODE" }
  $parsed = "$out" | ConvertFrom-Json
  if (-not $parsed.ok -or @($parsed.instances).Count -ne 0) { Fail "$shim instances printed '$out'" }

  $out = & $shim --no-such-option 2>$null
  if ($LASTEXITCODE -ne 64) { Fail "$shim with an unknown option exited $LASTEXITCODE, expected 64" }
  if (("$out" | ConvertFrom-Json).failure -ne 'usage') { Fail "$shim with an unknown option printed '$out'" }

  Write-Output "pack smoke ($shell): $shim --version, --help, guide, instances and exit 64 ok"
}
exit 0
