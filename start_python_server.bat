@echo off
cd /d "%~dp0"
echo [CV AI] Khoi dong DiemdanhTKT Python CV Server (port 5055)...

if exist ".venv\python.exe" (
    ".venv\python.exe" batch_upload_server.py
) else if exist ".venv\Scripts\python.exe" (
    ".venv\Scripts\python.exe" batch_upload_server.py
) else (
    python batch_upload_server.py
)
pause
