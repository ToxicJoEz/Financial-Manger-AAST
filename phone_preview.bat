@echo off
title AAST Course Management - phone preview
cd /d "%~dp0"
rem Opens the local app on your phone through a temporary Cloudflare link. Press Enter in this window to stop.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\phone-preview.ps1"
