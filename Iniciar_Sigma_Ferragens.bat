@echo off
cd /d "%~dp0"
set ELECTRON_RUN_AS_NODE=
start "" /b "%~dp0node_modules\electron\dist\electron.exe" .
