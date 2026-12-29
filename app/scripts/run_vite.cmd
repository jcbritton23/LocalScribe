@echo off
setlocal
for %%I in ("%~dp0..") do set "APP_ROOT=%%~fI"
set "LOGDIR=%APP_ROOT%\dev_logs"
if not exist "%LOGDIR%" mkdir "%LOGDIR%"
cd /d "%APP_ROOT%"
pnpm dev >> "%LOGDIR%\vite.log" 2>&1
