@echo off
REM Avvia FXP Forge con l'anteprima audio di Surge XT e apre il browser.
cd /d "%~dp0"
if not exist "preview\.venv\Scripts\python.exe" (
  echo Prima installazione dell'anteprima audio...
  py -3.12 -m venv preview\.venv || ( echo Serve Python 3.12: installalo da python.org & pause & exit /b 1 )
  preview\.venv\Scripts\python.exe -m pip install --quiet pedalboard numpy || ( pause & exit /b 1 )
)
preview\.venv\Scripts\python.exe preview\server.py --open
pause
