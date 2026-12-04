<#
.SYNOPSIS
  Blocks Diablo IV game data, or anything derived from it, from entering this public repository.

.DESCRIPTION
  Run with -Staged from the pre-commit hook (checks the staged contents of added, copied,
  modified and renamed files) or with -All in CI (checks every tracked file).
  Exits 1 and lists each offending file with the reason; exits 0 when everything is clean.

  Rules:
    1. Paths that only game data uses: exported meta folders, d4data helper files,
       real fixtures, indexes, snapshots, caches and raw game formats.
    2. Images only under assets/ and app/src-tauri/icons/.
    3. Files over 1 MB, except lock files and icons.
    4. Binary game formats, detected by their magic bytes (BLTE, DDS, meta, CoreTOC).
    5. Text that carries exported values ("__snoID__": <number> or "__typeHash__": <number>)
       unless it is an invented fixture marked with __synthetic__.
    6. Update-signing secret keys (minisign/rsign, plain or as the base64 file `tauri signer generate`
       writes), so the release key can't be committed by mistake.

  This is a safety net for honest mistakes, not a security boundary. Never bypass it
  with `git commit --no-verify`.
#>
[CmdletBinding()]
param(
  [switch]$Staged,
  [switch]$All
)

$ErrorActionPreference = 'Stop'

if ($Staged.IsPresent -eq $All.IsPresent) {
  Write-Error 'Use exactly one of -Staged or -All.'
  exit 2
}

$repoRoot = (git rev-parse --show-toplevel).Trim()
Set-Location $repoRoot

$maxBytes = 1MB
$bigFileAllowed = '^(package-lock\.json|Cargo\.lock|app/src-tauri/icons/.+)$'
$imageAllowed = '^(assets/|app/src-tauri/icons/)'
$imagePattern = '\.(png|jpe?g|gif|bmp|tga|webp|dds|ktx2?)$'
$syntheticPrefix = '^fixtures/synthetic/'
$syntheticMarker = '__synthetic__'
$exportedValue = '"__(snoID|typeHash)__"\s*:\s*-?\d'

# Signing secret keys start with this comment line; the key file Tauri writes is that text in base64. The markers are
# put together here so this file doesn't match them itself.
$keyComments = @('rsign', 'minisign') | ForEach-Object { "untrusted comment: $_ encrypted " + 'secret key' }
$secretKeyMarkers = @($keyComments) + @($keyComments | ForEach-Object {
    [Convert]::ToBase64String([System.Text.Encoding]::ASCII.GetBytes($_)).Substring(0, 60)
  })

# Folders and file names that only appear in game data exports or our derived stores.
$blockedPaths = @(
  @{ Pattern = '(^|/)base/meta/'; Reason = 'exported game data folder (base/meta)'; SyntheticOk = $true },
  @{ Pattern = '(^|/)enUS_(Text|Speech)/'; Reason = 'exported game text/speech folder'; SyntheticOk = $true },
  @{ Pattern = '(^|/)json/'; Reason = 'd4data export folder (json/)'; SyntheticOk = $false },
  @{ Pattern = '^fixtures/local/'; Reason = 'real-data fixtures are local only'; SyntheticOk = $false },
  @{ Pattern = '(^|/)(CoreTOC[^/]*|incomingSnoReferences|outgoingSnoReferences|GBID|snoFileInfo|snoGroups|EncryptedSNOs[^/]*|EncryptedNameDict[^/]*|definitions[^/]*|attributeList[^/]*|attributes|e[A-Z][A-Za-z]+)\.json$'; Reason = 'd4data helper/schema file'; SyntheticOk = $true },
  @{ Pattern = '\.dat\.json$'; Reason = 'exported .dat file'; SyntheticOk = $true },
  @{ Pattern = '(^|/)buildVersion\.txt$'; Reason = 'd4data build version file'; SyntheticOk = $false },
  @{ Pattern = '\.(sqlite|sqlite-wal|sqlite-shm|db|pack|zst|blte|idx|bin)$'; Reason = 'index, snapshot or raw game file'; SyntheticOk = $false },
  @{ Pattern = '(^|/)data\.\d{3}$'; Reason = 'CASC data archive'; SyntheticOk = $false },
  @{ Pattern = '(^|/)tex-cache/'; Reason = 'decoded texture cache'; SyntheticOk = $false }
)

# Magic bytes at the start of binary game formats.
$magics = @(
  @{ Bytes = [byte[]](0x42, 0x4C, 0x54, 0x45); Reason = 'BLTE-encoded game data' },
  @{ Bytes = [byte[]](0x44, 0x44, 0x53, 0x20); Reason = 'DDS texture' },
  @{ Bytes = [byte[]](0xEF, 0xBE, 0xAD, 0xDE); Reason = 'raw game meta file (0xDEADBEEF)' },
  @{ Bytes = [byte[]](0x11, 0x66, 0xDE, 0xBC); Reason = 'raw CoreTOC file' }
)

function Get-StagedBytes([string]$Path) {
  $psi = [System.Diagnostics.ProcessStartInfo]::new()
  $psi.FileName = 'git'
  $psi.Arguments = 'show ":' + $Path.Replace('"', '\"') + '"'
  $psi.RedirectStandardOutput = $true
  $psi.UseShellExecute = $false
  $psi.WorkingDirectory = $repoRoot
  $process = [System.Diagnostics.Process]::Start($psi)
  $buffer = [System.IO.MemoryStream]::new()
  $process.StandardOutput.BaseStream.CopyTo($buffer)
  $process.WaitForExit()
  if ($process.ExitCode -ne 0) { throw "git show failed for $Path" }
  return $buffer.ToArray()
}

function Test-StartsWith([byte[]]$Data, [byte[]]$Prefix) {
  if ($Data.Length -lt $Prefix.Length) { return $false }
  for ($i = 0; $i -lt $Prefix.Length; $i++) {
    if ($Data[$i] -ne $Prefix[$i]) { return $false }
  }
  return $true
}

if ($Staged) {
  $listing = git -c core.quotepath=off diff --cached --name-only --diff-filter=ACMR -z
} else {
  $listing = git -c core.quotepath=off ls-files -z
}
$files = @(($listing -join '') -split "`0" | Where-Object { $_ })

$violations = [System.Collections.Generic.List[string]]::new()

foreach ($path in $files) {
  $isSynthetic = $path -match $syntheticPrefix
  $pathBlocked = $false

  foreach ($rule in $blockedPaths) {
    if ($path -match $rule.Pattern -and -not ($isSynthetic -and $rule.SyntheticOk)) {
      $violations.Add("$path : $($rule.Reason)")
      $pathBlocked = $true
      break
    }
  }
  if ($pathBlocked) { continue }

  if ($path -match $imagePattern -and $path -notmatch $imageAllowed) {
    $violations.Add("$path : images are only allowed under assets/ and app/src-tauri/icons/")
    continue
  }

  if ($Staged) {
    $bytes = Get-StagedBytes $path
  } elseif (Test-Path -LiteralPath $path -PathType Leaf) {
    $bytes = [System.IO.File]::ReadAllBytes((Join-Path $repoRoot $path))
  } else {
    continue
  }

  if ($bytes.Length -gt $maxBytes -and $path -notmatch $bigFileAllowed) {
    $violations.Add(('{0} : {1:N1} MB is over the 1 MB limit' -f $path, ($bytes.Length / 1MB)))
    continue
  }

  $magicHit = $magics | Where-Object { Test-StartsWith $bytes $_.Bytes } | Select-Object -First 1
  if ($magicHit) {
    $violations.Add("$path : $($magicHit.Reason)")
    continue
  }

  if ($path -match '\.(png|ico|icns)$') { continue }

  $text = [System.Text.Encoding]::UTF8.GetString($bytes)
  if ($secretKeyMarkers | Where-Object { $text.Contains($_) } | Select-Object -First 1) {
    $violations.Add("$path : an update-signing secret key; keep it outside the repository")
    continue
  }
  if ($text -match $exportedValue) {
    if (-not ($text.Contains($syntheticMarker))) {
      $violations.Add("$path : contains exported values (`"__snoID__`"/`"__typeHash__`" with a number). Invented fixtures must contain the $syntheticMarker marker.")
    } elseif ($path -match '\.json$' -and -not $isSynthetic) {
      $violations.Add("$path : JSON fixtures belong under fixtures/synthetic/")
    }
  }
}

if ($violations.Count -gt 0) {
  Write-Host 'guard: blocked. These files look like game data, derived from it, or a secret key:' -ForegroundColor Red
  foreach ($v in $violations) { Write-Host "  $v" -ForegroundColor Red }
  Write-Host 'Unstage them (git restore --staged <file>). See scripts/guard.ps1 for the rules.' -ForegroundColor Red
  exit 1
}

Write-Host ("guard: OK ({0} files checked)" -f $files.Count)
exit 0
