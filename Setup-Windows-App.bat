@echo off
chcp 65001 >nul
echo ===============================================
echo   Naqil (ناقل) - Windows App Setup
echo ===============================================
if not exist "%~dp0node_modules" (
  echo Installing dependencies...
  call npm install --prefix "%~dp0"
)
powershell -NoProfile -Command "$dir = '%~dp0'.TrimEnd('\'); $ws = New-Object -ComObject WScript.Shell; $targets = @((Join-Path $dir 'Naqil.lnk'), (Join-Path ([Environment]::GetFolderPath('Desktop')) 'Naqil.lnk')); foreach ($t in $targets) { $sc = $ws.CreateShortcut($t); $sc.TargetPath = 'wscript.exe'; $sc.Arguments = '\"' + (Join-Path $dir 'LocalDrop-App.vbs') + '\"'; $sc.WorkingDirectory = $dir; $sc.IconLocation = (Join-Path $dir 'public\icons\localdrop.ico'); $sc.Description = 'Naqil - Encrypted P2P & Local Wi-Fi Messenger'; $sc.Save(); }; Write-Host 'Created Naqil shortcut in project folder and Desktop!'"
timeout /t 2 >nul
