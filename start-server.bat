@echo off
cd /d "%~dp0"
if not exist node_modules (
  echo Installing for the first time...
  call npm install --omit=dev
)
echo Starting Order Tracker. Keep this window open.
call npm start
pause
