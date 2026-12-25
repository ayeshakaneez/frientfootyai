@echo off
setlocal
cd /d "%~dp0"
set "EXPO_NO_TELEMETRY=1"
set "EXPO_OFFLINE=1"
set "NETWORK=--localhost"
if /I "%~1"=="phone" set "NETWORK=--lan"
if not exist "node_modules\.bin\expo.cmd" (
    echo Install the project dependencies with npm ci first.
    pause
    exit /b 1
)
call "node_modules\.bin\expo.cmd" start --port 8081 %NETWORK% --max-workers 2
if errorlevel 1 pause
