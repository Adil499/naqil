@echo off
chcp 65001 >nul
powershell -NoProfile -Command "$src = Join-Path '%~dp0' 'LocalDrop Chat.lnk'; $dst = Join-Path ([Environment]::GetFolderPath('Desktop')) 'LocalDrop Chat.lnk'; Copy-Item -LiteralPath $src -Destination $dst -Force; Write-Host 'Shortcut pinned to Desktop!'"
timeout /t 2 >nul
