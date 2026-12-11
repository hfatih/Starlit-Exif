$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath (Join-Path $PSScriptRoot '..')
$cache = New-Item -ItemType Directory -Force '.starlit-cache'
$zip = Join-Path $cache 'qpdf-12.4.3.zip'
$sha = 'A57BCFB65B55586401A53A70A723C5AB831CBFCD88333ED230E401BA10B885FB'
if (!(Test-Path -LiteralPath $zip)) {
    Invoke-WebRequest -Uri 'https://github.com/qpdf/qpdf/releases/download/v12.4.3/qpdf-12.4.3-mingw64.zip' -OutFile $zip
}
if ((Get-FileHash -LiteralPath $zip).Hash -ne $sha) { throw 'qpdf archive checksum mismatch' }
Expand-Archive -LiteralPath $zip -DestinationPath $cache -Force
$destination = New-Item -ItemType Directory -Force '.starlit-cache/qpdf'
Get-ChildItem -LiteralPath (Join-Path $cache 'qpdf-12.4.3-mingw64/bin') -File |
    Where-Object { $_.Extension -eq '.dll' -or $_.Name -eq 'qpdf.exe' } |
    Copy-Item -Destination $destination -Force
& (Join-Path $destination 'qpdf.exe') --copyright | Set-Content -LiteralPath (Join-Path $destination 'LICENSE.txt')
if ($LASTEXITCODE) { exit $LASTEXITCODE }
