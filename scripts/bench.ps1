<#
.SYNOPSIS
  Times a full index run and reports duration, peak memory and index size.

.EXAMPLE
  pwsh scripts/bench.ps1 -Folder D:\exports\json -Label "3.3.0 own"
  pwsh scripts/bench.ps1 -Folder D:\exports\json -Label "3.3.0 own" -Fresh   # delete the index first

  Uses target\release\hcodex.exe (built if missing). Set HORADRIC_CODEX_HOME to bench into a scratch folder.
#>
param(
  [Parameter(Mandatory)] [string] $Folder,
  [Parameter(Mandatory)] [string] $Label,
  [int] $Threads = 0,
  [switch] $Fresh,
  [switch] $NoFloats
)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$exe = Join-Path $repo 'target\release\hcodex.exe'
if (-not (Test-Path $exe)) {
  Push-Location $repo
  try { cargo build --release -p codex-cli | Out-Host } finally { Pop-Location }
}

$builds = & $exe builds | ConvertFrom-Json
$existing = $builds | Where-Object { $_.label -eq $Label }
if ($Fresh -and $existing) {
  $info = & $exe info | ConvertFrom-Json
  $dir = Join-Path $info.buildsDir $existing.id
  Write-Host "Removing existing index $dir"
  Remove-Item -Recurse -Force $dir
}

$argList = @('index', $Folder, '--label', $Label)
if ($Threads -gt 0) { $argList += @('--threads', $Threads) }
if ($NoFloats) { $argList += '--no-floats' }

$stdout = [IO.Path]::GetTempFileName()
$sw = [Diagnostics.Stopwatch]::StartNew()
$p = Start-Process -FilePath $exe -ArgumentList ($argList | ForEach-Object { if ($_ -match '\s') { "`"$_`"" } else { $_ } }) `
  -NoNewWindow -PassThru -RedirectStandardOutput $stdout
$peak = 0
while (-not $p.HasExited) {
  try { $p.Refresh(); if ($p.WorkingSet64 -gt $peak) { $peak = $p.WorkingSet64 } } catch { }
  Start-Sleep -Milliseconds 500
}
$sw.Stop()
$summary = Get-Content $stdout -Raw | ConvertFrom-Json
Remove-Item $stdout

$build = (& $exe builds | ConvertFrom-Json) | Where-Object { $_.label -eq $Label }
[pscustomobject]@{
  label        = $Label
  exitCode     = $p.ExitCode
  seconds      = [math]::Round($sw.Elapsed.TotalSeconds, 1)
  peakMemoryMB = [math]::Round($peak / 1MB)
  files        = $summary.files
  parsed       = $summary.filesParsed
  unchanged    = $summary.filesUnchanged
  errors       = $summary.errors
  dataGB       = [math]::Round($build.bytes / 1GB, 2)
  indexGB      = [math]::Round($build.indexBytes / 1GB, 2)
} | ConvertTo-Json
