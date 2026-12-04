<#
.SYNOPSIS
  Self-test for scripts/guard.ps1. Builds throwaway git repos in the temp folder, stages one
  case at a time and checks the guard's verdict. Nothing here touches the real repository.

  The sample "exported" content below is invented (__synthetic__), not game data.
#>
$ErrorActionPreference = 'Stop'

$guard = Join-Path $PSScriptRoot 'guard.ps1'
$shell = (Get-Process -Id $PID).Path
$failures = 0

function Invoke-Case {
  param(
    [string]$Name,
    [string]$Path,
    [byte[]]$Bytes,
    [bool]$ExpectBlocked
  )
  $repo = Join-Path ([System.IO.Path]::GetTempPath()) ("hc-guard-" + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $repo | Out-Null
  try {
    Push-Location $repo
    git init -q
    $full = Join-Path $repo $Path
    New-Item -ItemType Directory -Force -Path (Split-Path $full -Parent) | Out-Null
    [System.IO.File]::WriteAllBytes($full, $Bytes)
    git add -f -- $Path
    $output = (& $shell -NoProfile -File $guard -Staged *>&1 | Out-String)
    $code = $LASTEXITCODE
    # A crash must not count as "blocked": require the guard's own verdict line too.
    $verdict = if ($code -eq 1 -and $output -match 'guard: blocked') { 'blocked' }
      elseif ($code -eq 0 -and $output -match 'guard: OK') { 'allowed' }
      else { "error (exit $code): $($output.Trim())" }
    $blocked = $verdict -eq 'blocked'
    $ok = ($verdict -in 'blocked', 'allowed') -and ($blocked -eq $ExpectBlocked)
    if ($ok) {
      Write-Host "  ok    $Name ($verdict)"
    } else {
      Write-Host "  FAIL  $Name (was $verdict)" -ForegroundColor Red
      $script:failures++
    }
  } finally {
    Pop-Location
    Remove-Item -Recurse -Force -LiteralPath $repo
  }
}

function Utf8([string]$Text) { [System.Text.Encoding]::UTF8.GetBytes($Text) }

$fakeExport = '{ "__fileName__": "base/meta/Item/Fake.itm", "__snoID__": 123456, "__type__": "ItemDefinition", "__typeHash__": 42 }'
$fakeSynthetic = '{ "__synthetic__": true, "__snoID__": 1, "__type__": "ItemDefinition", "__typeHash__": 1 }'

# A made-up signing key in both shapes (the comment line is split so this file doesn't match it).
$fakeKeyText = "untrusted comment: rsign encrypted " + "secret key`nRWRTY0Iy__synthetic__AAAA`n"
$fakeKeyFile = [Convert]::ToBase64String((Utf8 $fakeKeyText))
$fakePublicKey = "untrusted comment: minisign public key: 0000`nRWQ__synthetic__AAAA`n"

Write-Host 'guard self-test'
Invoke-Case 'exported-looking JSON is blocked' 'notes/Fake.itm.json' (Utf8 $fakeExport) $true
Invoke-Case 'export folder layout is blocked' 'stuff/base/meta/Item/Fake.itm.json' (Utf8 '{}') $true
Invoke-Case 'json/ folder is blocked' 'json/readme.txt' (Utf8 'hello') $true
Invoke-Case 'local fixtures are blocked' 'fixtures/local/a.txt' (Utf8 'x') $true
Invoke-Case 'd4data helper file is blocked' 'CoreTOC_flat.json' (Utf8 '{}') $true
Invoke-Case 'enum helper file is blocked' 'data/eActorType.json' (Utf8 '{}') $true
Invoke-Case 'index database is blocked' 'cache/index.sqlite' (Utf8 'x') $true
Invoke-Case 'BLTE magic is blocked' 'blob/thing.dat' ([byte[]](0x42, 0x4C, 0x54, 0x45, 0, 0, 0, 0)) $true
Invoke-Case 'DDS magic is blocked' 'img/thing.raw' ([byte[]](0x44, 0x44, 0x53, 0x20, 0, 0)) $true
Invoke-Case 'image outside assets is blocked' 'docs/shot.png' ([byte[]](0x89, 0x50, 0x4E, 0x47)) $true
Invoke-Case 'file over 1 MB is blocked' 'docs/big.txt' ([byte[]]::new(1MB + 1)) $true
Invoke-Case 'synthetic fixture is allowed' 'fixtures/synthetic/b1/base/meta/Item/Fake.itm.json' (Utf8 $fakeSynthetic) $false
Invoke-Case 'synthetic-marked JSON outside fixtures is blocked' 'notes/Fake.json' (Utf8 $fakeSynthetic) $true
Invoke-Case 'source code is allowed' 'crates/x/src/lib.rs' (Utf8 'pub fn f() -> u32 { 1 }') $false
Invoke-Case 'field names without values are allowed' 'docs/notes.md' (Utf8 'Every file starts with "__snoID__" and "__type__".') $false
Invoke-Case 'signing secret key is blocked' 'keys/release.txt' (Utf8 $fakeKeyText) $true
Invoke-Case 'base64 signing key file is blocked' 'notes/updater' (Utf8 $fakeKeyFile) $true
Invoke-Case 'public key is allowed' 'keys/release.pub' (Utf8 $fakePublicKey) $false
Invoke-Case 'app icon is allowed' 'app/src-tauri/icons/icon.png' ([byte[]](0x89, 0x50, 0x4E, 0x47)) $false

if ($failures -gt 0) {
  Write-Host "guard self-test: $failures case(s) failed" -ForegroundColor Red
  exit 1
}
Write-Host 'guard self-test: all cases passed'
