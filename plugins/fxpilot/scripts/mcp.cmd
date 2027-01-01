@echo off
rem MCP do plugin: `fxpilot.exe plugin`, o de FXPILOT_EXE, o de .fxpilot\bin ou o da versao mais recente em
rem .fxmind\tools\fxpilot; sem o fxpilot.exe, o mcp.ps1, que so sabe instalar.
rem Sem rotulos: o cmd se perde neles quando o arquivo vem com fim de linha LF.
setlocal
rem Um programa solto na pasta do projeto nao conta.
set "NoDefaultCurrentDirectoryInExePath=1"

set "FXEXE="
if defined FXPILOT_EXE if exist "%FXPILOT_EXE%" set "FXEXE=%FXPILOT_EXE%"
if not defined FXEXE if exist "%USERPROFILE%\.fxpilot\bin\fxpilot.exe" set "FXEXE=%USERPROFILE%\.fxpilot\bin\fxpilot.exe"
rem A pasta de versao modificada por ultimo que tem o fxpilot.exe.
if not defined FXEXE for /f "delims=" %%D in ('dir /b /ad /o-d "%USERPROFILE%\.fxmind\tools\fxpilot" 2^>nul') do if not defined FXEXE if exist "%USERPROFILE%\.fxmind\tools\fxpilot\%%D\fxpilot.exe" set "FXEXE=%USERPROFILE%\.fxmind\tools\fxpilot\%%D\fxpilot.exe"
if defined FXEXE "%FXEXE%" plugin
if defined FXEXE exit /b

rem Herdado do PowerShell 7, faria o 5.1 carregar os modulos errados.
set "PSModulePath="
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "%~dp0mcp.ps1"
exit /b
