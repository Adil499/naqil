@echo off
chcp 65001 >nul
powershell -NoProfile -Command "$src = Join-Path '%~dp0' 'Naqil.lnk'; $dst = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Naqil.lnk'; Copy-Item -LiteralPath $src -Destination $dst -Force; Write-Host 'Naqil shortcut pinned to Desktop!'"
timeout /t 2 >nul
