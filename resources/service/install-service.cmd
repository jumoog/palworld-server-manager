@echo off
REM ---------------------------------------------------------------------------
REM Double-clickable installer for the Palworld Server Manager Windows service.
REM
REM Re-launches Install-Service.ps1 elevated (you'll get a UAC prompt) and hands
REM it THIS user's %APPDATA% path. That last part matters: once elevated,
REM %APPDATA% points at whichever account approved the prompt, which is often not
REM the account that has been using the app -- and the data migration would then
REM quietly find nothing to migrate.
REM ---------------------------------------------------------------------------
setlocal

set "PS1=%~dp0Install-Service.ps1"
set "SRC=%APPDATA%\palworld-server-manager"

echo Requesting administrator rights...

powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "Start-Process powershell -Verb RunAs -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-NoExit','-File','%PS1%','-SourceDataDir','%SRC%'"

if errorlevel 1 (
  echo.
  echo Could not start the elevated installer. Right-click Install-Service.ps1 and
  echo choose "Run with PowerShell" as an administrator instead.
  pause
)

endlocal
