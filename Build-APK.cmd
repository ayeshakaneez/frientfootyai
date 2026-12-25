@echo off
setlocal
cd /d "%~dp0"
"%~dp0.venv\Scripts\python.exe" -B "%~dp0scripts\build_apk.py"
if errorlevel 1 pause
