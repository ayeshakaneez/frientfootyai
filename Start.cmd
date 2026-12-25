@echo off
setlocal
cd /d "%~dp0"
start "Friend Footy API 8002" "%ComSpec%" /d /c Start-Backend.cmd
start "Friend Footy Expo 8081" "%ComSpec%" /d /c Start-Frontend.cmd
echo Open http://127.0.0.1:8081 in your browser when both servers are ready.
