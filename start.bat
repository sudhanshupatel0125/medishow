@echo off
title MediVault Medical Stock QR Showcase Server
cd /d "%~dp0"
echo Starting MediVault Stock Showcase Server...
start "" http://localhost:3000
node scripts/dev-server.js
pause
