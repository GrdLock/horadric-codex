<#
.SYNOPSIS
  Builds the Windows installer and a portable zip into dist\.

.DESCRIPTION
  Builds hcodex (the CLI and MCP server), then the app with `tauri build`, which also makes the NSIS installer
  (per-user, no admin rights; it includes hcodex.exe). The portable zip holds the app, hcodex.exe, the README, the
  docs (with the images they show, so their links work offline), CONTRIBUTING, the license and NOTICE; it runs
  without installing and keeps its data in the same app data folder as the installed app.

  Tauri downloads its NSIS tools from its GitHub releases the first time it makes an installer. Use -NoInstaller to
  build only the portable zip.

  In-app updates: the installer is signed with the release key (`tauri signer sign`), which writes
  `<installer>.sig` next to it. Upload both to the GitHub release; the app checks the download against the public key
  built into it (UPDATE_PUBLIC_KEY in crates/codex-core/src/update.rs) and installs only if it matches. The key comes
  from TAURI_SIGNING_PRIVATE_KEY_PATH (or TAURI_SIGNING_PRIVATE_KEY) and TAURI_SIGNING_PRIVATE_KEY_PASSWORD. Keep the
  key file outside the repository (the guard blocks it). Without a key the installer is left unsigned and the app
  sends users to the release page instead.

.PARAMETER NoInstaller
  Skip the installer and make only the portable zip.

.EXAMPLE
  pwsh scripts/package.ps1
  pwsh scripts/package.ps1 -NoInstaller
#>
param([switch]$NoInstaller)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Push-Location $root
try {
  $version = (Get-Content 'app/src-tauri/tauri.conf.json' -Raw | ConvertFrom-Json).version

  Write-Host 'Building hcodex (CLI and MCP server)...'
  cargo build --release -p codex-cli
  if ($LASTEXITCODE) { throw 'cargo build failed' }

  Write-Host ($NoInstaller ? 'Building the app...' : 'Building the app and its installer...')
  $tauriArgs = @('tauri', 'build', '--config', 'app/src-tauri/tauri.release.conf.json')
  if ($NoInstaller) { $tauriArgs += '--no-bundle' }
  npx @tauriArgs
  if ($LASTEXITCODE) { throw 'tauri build failed' }

  $dist = Join-Path $root 'dist'
  New-Item -ItemType Directory -Force $dist | Out-Null

  $name = "HoradricCodex-$version-portable-x64"
  $stage = Join-Path $dist $name
  if (Test-Path $stage) { Remove-Item -Recurse -Force $stage }
  New-Item -ItemType Directory $stage | Out-Null
  Copy-Item 'target/release/horadric-codex.exe' (Join-Path $stage 'Horadric Codex.exe')
  Copy-Item 'target/release/hcodex.exe' $stage
  Copy-Item 'README.md', 'CONTRIBUTING.md', 'LICENSE', 'NOTICE' $stage
  # The docs, and the images the README shows, keep their relative paths so the links work in the unzipped folder.
  New-Item -ItemType Directory (Join-Path $stage 'docs'), (Join-Path $stage 'assets/logo'),
    (Join-Path $stage 'assets/screenshots') | Out-Null
  Copy-Item 'docs/*.md' (Join-Path $stage 'docs')
  Copy-Item 'assets/logo/logo.webp' (Join-Path $stage 'assets/logo')
  Copy-Item 'assets/screenshots/*' (Join-Path $stage 'assets/screenshots')
  $zip = Join-Path $dist "$name.zip"
  if (Test-Path $zip) { Remove-Item $zip }
  Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $zip
  Remove-Item -Recurse -Force $stage

  if (-not $NoInstaller) {
    $setup = Get-ChildItem 'target/release/bundle/nsis/*-setup.exe' | Sort-Object LastWriteTime | Select-Object -Last 1
    if (-not $setup) { throw 'tauri build made no installer' }
    Copy-Item $setup.FullName $dist
    $signed = Join-Path $dist $setup.Name
    if ($env:TAURI_SIGNING_PRIVATE_KEY_PATH -or $env:TAURI_SIGNING_PRIVATE_KEY) {
      Write-Host 'Signing the installer for in-app updates...'
      npx tauri signer sign $signed
      if ($LASTEXITCODE) { throw 'signing the installer failed' }
      if (-not (Test-Path -LiteralPath "$signed.sig")) { throw 'signing made no .sig file' }
    } else {
      Write-Warning ('No signing key set (TAURI_SIGNING_PRIVATE_KEY_PATH): the installer is unsigned, so this release ' +
        'can only be installed from its release page.')
    }
  }

  Write-Host ''
  Get-ChildItem $dist -File | ForEach-Object {
    '{0,-48} {1,7:N1} MB  sha256 {2}' -f $_.Name, ($_.Length / 1MB), (Get-FileHash $_.FullName -Algorithm SHA256).Hash
  }
}
finally {
  Pop-Location
}
