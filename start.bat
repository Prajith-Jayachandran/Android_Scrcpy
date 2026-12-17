@echo off
setlocal enabledelayedexpansion
title Aether Mirror - Android Web Dashboard

cd /d "%~dp0"
set "PORT=3000"

echo.
echo ========================================================
echo   🚀 Starting Aether Mirror on Windows
echo   🌐 Dashboard: https://127.0.0.1:%PORT%
echo ========================================================
echo.

:: Check Node.js
where node >nul 2>&1
if %ERRORLEVEL% neq 0 (
    echo Error: Node.js was not found in PATH.
    echo Please install Node.js from https://nodejs.org
    pause
    exit /b 1
)

:: Provision the loopback certificate before starting the server
if not exist "%USERPROFILE%\.aether-mirror\localhost.pem" (
    call npm run setup:tls
    if %ERRORLEVEL% neq 0 (
        echo Secure Mode certificate setup failed.
        pause
        exit /b 1
    )
)

:: Start Next.js server
start "Aether Mirror Server" /b cmd /c "call npm start"

:: Open only after the HTTPS port is accepting connections
for /l %%i in (1,1,40) do (
    powershell -NoProfile -Command "$c=New-Object Net.Sockets.TcpClient; try{$c.Connect('127.0.0.1',%PORT%); exit 0}catch{exit 1}finally{$c.Dispose()}" >nul 2>&1
    if not errorlevel 1 goto :open_dashboard
    timeout /t 1 /nobreak >nul
)
echo Server did not become ready. Check the server window for the startup error.
pause
exit /b 1

:open_dashboard
:: Launch browser in locked-down App Window mode (no URL bar, DevTools disabled)
start "" msedge.exe --app=https://127.0.0.1:%PORT% --disable-devtools 2>nul || start "" chrome.exe --app=https://127.0.0.1:%PORT% --disable-devtools 2>nul || start "" https://127.0.0.1:%PORT%
exit /b 0

call npm start
if %ERRORLEVEL% neq 0 (
    echo Server exited with code %ERRORLEVEL%.
    pause
)
