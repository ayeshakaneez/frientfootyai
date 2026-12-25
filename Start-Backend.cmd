@echo off
setlocal
cd /d "%~dp0backend"
set "FOOTY_SQL_SERVER=.\SQLEXPRESS"
set "FOOTY_SQL_DATABASE=Friend_Footy_DB"
set "FOOTY_ODBC_DRIVER=ODBC Driver 18 for SQL Server"
set "PYTHONDONTWRITEBYTECODE=1"
set "PYTHONUTF8=1"
set "FFMPEG_BINARY=%~dp0tools\ffmpeg.exe"
set "FFPROBE_BINARY=%~dp0tools\ffprobe.exe"
set "PATH=%~dp0tools;%~dp0.venv\Scripts;%PATH%"
set "BIND_ADDRESS=127.0.0.1"
if /I "%~1"=="phone" set "BIND_ADDRESS=0.0.0.0"
"%~dp0.venv\Scripts\python.exe" -m uvicorn backend.app:app --host %BIND_ADDRESS% --port 8002
if errorlevel 1 pause
