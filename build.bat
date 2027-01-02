@echo off
setlocal
cd /d "%~dp0app-tauri"
if errorlevel 1 exit /b 1
call npm.cmd ci
if errorlevel 1 exit /b %errorlevel%
call npm.cmd run tauri build -- --bundles nsis -- --locked
exit /b %errorlevel%
