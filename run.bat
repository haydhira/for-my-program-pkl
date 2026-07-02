@echo off
setlocal enabledelayedexpansion
title OEE Launcher

set "IP=127.0.0.1"
for /f "tokens=2 delims=:" %%a in ('ipconfig ^| findstr /i "IPv4"') do (
    set "RAW_IP=%%a"
    set "IP=!RAW_IP: =!"
    goto found_ip
)
:found_ip

echo ======================================
echo URL : http://%IP%:8080
echo ======================================
echo.

start "WebSocket & API Server (Port 3000)" cmd /k "node server.js"

php artisan serve --host=0.0.0.0 --port=8080

pause