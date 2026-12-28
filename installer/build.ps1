# 本体を組み立て、インストーラー target/release/Net-Kit_<版>_x64-setup.exe を作る。NSIS 3 が要る
$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot)
cargo build --release --locked
if ($LASTEXITCODE) { throw '本体を組み立てられません' }
$version = (cargo metadata --no-deps --format-version 1 | ConvertFrom-Json).packages.Where({ $_.name -eq 'net-kit' }).version
$makensis = (Get-Command makensis -ErrorAction SilentlyContinue).Source
if (!$makensis) { $makensis = "${env:ProgramFiles(x86)}\NSIS\makensis.exe" }
if (!(Test-Path $makensis)) { throw 'NSIS が見つかりません。https://nsis.sourceforge.io/ から入れてください' }
& $makensis /INPUTCHARSET UTF8 "/DVERSION=$version" installer\net-kit.nsi
if ($LASTEXITCODE) { throw 'インストーラーを作れません' }
Get-Item "target\release\Net-Kit_${version}_x64-setup.exe"
