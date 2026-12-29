@echo off
setlocal
for %%I in ("%~dp0..") do set "APP_ROOT=%%~fI"
for %%I in ("%APP_ROOT%\..") do set "REPO_ROOT=%%~fI"
set "LOGDIR=%APP_ROOT%\dev_logs"
if not exist "%LOGDIR%" mkdir "%LOGDIR%"
cd /d "%REPO_ROOT%\packages\attachments\server"
set VITE_ATTACHMENTS_PORT=%VITE_ATTACHMENTS_PORT%
set "PY_EXE=%CD%\.venv\Scripts\python.exe"
if not exist "%PY_EXE%" set "PY_EXE=%APP_ROOT%\runtime\python\win-x64\python.exe"
if not exist "%PY_EXE%" set "PY_EXE=%APP_ROOT%\runtime\python\win-x64\python\python.exe"
if not exist "%PY_EXE%" set "PY_EXE=python"
"%PY_EXE%" start.py >> "%LOGDIR%\sidecar.log" 2>&1
