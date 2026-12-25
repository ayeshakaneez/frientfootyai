@echo off
setlocal
cd /d "%~dp0"
"%~dp0.venv\Scripts\python.exe" -B "%~dp0scripts\usb.py"
if errorlevel 1 pause
