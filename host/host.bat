@echo off
rem Native Messaging host launcher. ASCII only: cmd parses .bat as GBK.
rem python path is written to python_path.txt by install_host.ps1
setlocal enabledelayedexpansion
set "HERE=%~dp0"
set "PYEXE="
if exist "%HERE%python_path.txt" (
  set /p PYEXE=<"%HERE%python_path.txt"
)
if not defined PYEXE set "PYEXE=pythonw"
if not exist "%PYEXE%" set "PYEXE=pythonw"
"%PYEXE%" "%HERE%host.py"
