@echo off
rem CLI do AgentOrbit. Uso: agentorbit install ^| uninstall ^| status ^| drain [--dry-run]
node "%~dp0src\cli\main.ts" %*
