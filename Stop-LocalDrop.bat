@echo off
chcp 65001 >nul
powershell -NoProfile -Command "$procs = Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.CommandLine -like '*server.js*' }; if ($procs) { $procs | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }; Write-Host 'LocalDrop Chat server stopped.' } else { Write-Host 'No running LocalDrop Chat server found.' }"
timeout /t 2 >nul
