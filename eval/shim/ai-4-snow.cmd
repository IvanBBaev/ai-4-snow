@echo off
rem Eval PATH shim (Windows: cmd.exe, PowerShell, and spawn with a shell). Put eval\shim first
rem on PATH; every ai-4-snow call is logged and answered from mocks by shim.mjs.
rem AI4SNOW_EVAL_NODE picks the node binary (default: node).
setlocal
set "AI4SNOW_EVAL_NODE_EXE=node"
if defined AI4SNOW_EVAL_NODE set "AI4SNOW_EVAL_NODE_EXE=%AI4SNOW_EVAL_NODE%"
"%AI4SNOW_EVAL_NODE_EXE%" "%~dp0shim.mjs" %*
exit /b %ERRORLEVEL%
