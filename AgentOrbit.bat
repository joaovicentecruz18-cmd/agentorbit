@echo off
rem Atalho do AgentOrbit: inicia o servidor (janela minimizada "AgentOrbit") e abre o navegador.
rem Se o servidor ja estiver no ar, so abre o navegador. Para parar: feche a janela "AgentOrbit".
rem Porta diferente da padrao: AgentOrbit.bat 4800
setlocal
cd /d "%~dp0"
set "PORT=%~1"
if "%PORT%"=="" set "PORT=4747"
set "URL=http://127.0.0.1:%PORT%"

where node >nul 2>&1 || (
  echo Node.js nao encontrado no PATH. Instale o Node 24 ou mais novo.
  pause
  exit /b 1
)
if not exist "dist\index.html" (
  echo Interface ainda nao compilada. Rode uma vez: npm install ^&^& npm run build
  pause
  exit /b 1
)

call :alive && goto open
start "AgentOrbit" /min node "%~dp0src\cli\main.ts" start --port %PORT%

set /a N=0
:wait
call :alive && goto open
set /a N+=1
if %N% geq 20 (
  echo O servidor nao respondeu em %URL%. Veja a janela "AgentOrbit".
  pause
  exit /b 1
)
ping -n 2 127.0.0.1 >nul
goto wait

:open
start "" "%URL%"
exit /b 0

:alive
curl.exe -s -m 1 "%URL%/health" 2>nul | findstr /c:"\"app\":\"agentorbit\"" >nul
exit /b %errorlevel%
