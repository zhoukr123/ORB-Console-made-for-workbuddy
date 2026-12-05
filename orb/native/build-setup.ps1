# Build orb-setup.exe (ORB installer wizard)
#
# Same MSVC/Windows Kit auto-detect approach as build-sfx.ps1: never rely on
# vcvars64.bat or the registry (reg.exe can be blocked in restricted envs).
# Extra vs build-sfx: compiles orb-setup.rc (icon) with rc.exe and links
# shell32/ole32/advapi32/uuid/comctl32 for shortcuts, registry and progress bar.
#
# Usage: powershell -ExecutionPolicy Bypass -File native\build-setup.ps1
# NOTE: keep this file pure ASCII (Windows PowerShell 5.1 reads UTF-8 no-BOM as ANSI).

$ErrorActionPreference = 'Stop'

$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$srcDir = Join-Path $here 'src'
$dist = Join-Path $here 'dist'
$icon = Join-Path (Split-Path -Parent $here) 'desktop\icon.ico'
if (-not (Test-Path $dist)) { New-Item -ItemType Directory -Path $dist -Force | Out-Null }
$out = Join-Path $dist 'orb-setup.exe'
$obj = Join-Path $dist 'orb-setup.obj'
$coreObj = Join-Path $dist 'orb-setup-core.obj'
$res = Join-Path $dist 'orb-setup.res'

foreach ($f in @((Join-Path $srcDir 'orb-setup.c'), (Join-Path $srcDir 'orb-setup-core.c'),
                 (Join-Path $srcDir 'orb-setup-core.h'), (Join-Path $srcDir 'orb-setup.rc'), $icon)) {
  if (-not (Test-Path $f)) { throw "source not found: $f" }
}

Write-Output "== detect MSVC =="
$clCandidates = @()
foreach ($root in @('D:\vs', 'C:\Program Files\Microsoft Visual Studio', 'C:\Program Files (x86)\Microsoft Visual Studio')) {
  if (-not (Test-Path $root)) { continue }
  $found = Get-ChildItem -LiteralPath $root -Filter 'cl.exe' -Recurse -File -Force -ErrorAction SilentlyContinue |
           Where-Object { $_.FullName -match '\\Hostx64\\x64\\cl\.exe$' }
  if ($found) { $clCandidates += $found }
}
if (-not $clCandidates) { throw "cl.exe (Hostx64\x64) not found" }
$cl = $clCandidates | Sort-Object { $_.Directory.Parent.Parent.Parent.Name } | Select-Object -Last 1
$msvcRoot = $cl.Directory.Parent.Parent.Parent.FullName
Write-Output "   cl   : $($cl.FullName)"
Write-Output "   MSVC : $msvcRoot"

Write-Output ""
Write-Output "== detect Windows SDK =="
$kitsCandidates = @(
  'C:\Program Files (x86)\Windows Kits\10',
  'D:\Windows Kits\10',
  'C:\Program Files\Windows Kits\10'
) | Where-Object { Test-Path $_ }
$kits = $null; $ver = $null
foreach ($k in $kitsCandidates) {
  $v = (Get-ChildItem (Join-Path $k 'Include') -Directory -ErrorAction SilentlyContinue |
        Sort-Object Name | Select-Object -Last 1).Name
  if ($v -and (Test-Path (Join-Path $k "Lib\$v"))) { $kits = $k; $ver = $v; break }
}
if (-not $kits) { throw "no Windows Kits with Include/Lib" }
Write-Output "   Kits : $kits  (version $ver)"

$incDirs = @(
  (Join-Path $msvcRoot 'include'),
  (Join-Path $kits "Include\$ver\ucrt"),
  (Join-Path $kits "Include\$ver\shared"),
  (Join-Path $kits "Include\$ver\um")
)
$libDirs = @(
  (Join-Path $msvcRoot 'lib\x64'),
  (Join-Path $kits "Lib\$ver\ucrt\x64"),
  (Join-Path $kits "Lib\$ver\um\x64")
)
foreach ($d in ($incDirs + $libDirs)) { if (-not (Test-Path $d)) { throw "missing directory: $d" } }

$env:INCLUDE = ($incDirs -join ';')
$env:LIB = ($libDirs -join ';')
$env:PATH = "$($cl.Directory.FullName);" + $env:PATH

Write-Output ""
Write-Output "== compile resource (icon) =="
$rc = Join-Path $kits "bin\$ver\x64\rc.exe"
if (-not (Test-Path $rc)) { throw "rc.exe not found: $rc" }
# /i <srcDir> so #include and ICON "icon.ico" resolve. Copy icon next to .rc first.
$iconCopy = Join-Path $srcDir 'icon.ico'
Copy-Item -LiteralPath $icon -Destination $iconCopy -Force
& $rc /nologo /i $srcDir /fo $res (Join-Path $srcDir 'orb-setup.rc')
if ($LASTEXITCODE -ne 0) { throw "rc failed, exit code $LASTEXITCODE" }

Write-Output ""
Write-Output "== compile C sources =="
$clFlags = @('/nologo', '/O2', '/W3', '/utf-8', '/DUNICODE', '/D_UNICODE',
             '/D_CRT_SECURE_NO_WARNINGS', '/I', $srcDir,
             "/Fo:$dist\", '/c')
& $cl.FullName @clFlags (Join-Path $srcDir 'orb-setup.c') (Join-Path $srcDir 'orb-setup-core.c')
if ($LASTEXITCODE -ne 0) { throw "compile failed, exit code $LASTEXITCODE" }

Write-Output ""
Write-Output "== link =="
# /SUBSYSTEM:WINDOWS -> no console flash; /ENTRY:wmainCRTStartup keeps wmain argv wide.
& $cl.FullName /nologo "/Fe:$out" $obj $coreObj $res `
  /link /SUBSYSTEM:WINDOWS /ENTRY:wmainCRTStartup `
  shell32.lib ole32.lib advapi32.lib uuid.lib comctl32.lib user32.lib gdi32.lib
if ($LASTEXITCODE -ne 0) { throw "link failed, exit code $LASTEXITCODE" }
if (-not (Test-Path $out)) { throw "output missing: $out" }
$size = (Get-Item $out).Length
Write-Output ""
Write-Output "== ok =="
Write-Output "   output: $out  ($size bytes)"
Write-Output ""
Write-Output "== self-check: --probe on stub (expect non-zero: not a package) =="
$p = Start-Process -FilePath $out -ArgumentList '--probe' -Wait -PassThru -WindowStyle Hidden
Write-Output "   exit code (expect non-zero): $($p.ExitCode)"
if ($p.ExitCode -eq 0) { throw "self-check failed: stub accepted itself as a package" }
