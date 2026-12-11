@echo off
cd /d "%~dp0"
echo [NFC Bridge] Khoi dong DiemdanhTKT NFC Bridge Server (port 5056)...

if exist ".venv\python.exe" (
    ".venv\python.exe" nfc_bridge_server.py
) else if exist ".venv\Scripts\python.exe" (
    ".venv\Scripts\python.exe" nfc_bridge_server.py
) else (
    python nfc_bridge_server.py
)
pause
