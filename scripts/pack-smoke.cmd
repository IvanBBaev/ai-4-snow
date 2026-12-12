@echo off
rem Pack smoke for cmd.exe. Run by scripts/pack-smoke.mjs with the installed shim first on
rem PATH, AI4SNOW_HOME on an empty folder and AI4SNOW_EXPECT_VERSION set. Each check runs
rem through the .cmd shim, found through PATHEXT and then named explicitly. Scratch output
rem goes to the current folder (the smoke's temporary folder).
setlocal
set "V=%AI4SNOW_EXPECT_VERSION%"

for %%S in (ai-4-snow ai-4-snow.cmd) do (
  call :check %%S || exit /b 1
)
exit /b 0

:check
set "SHIM=%~1"

call %SHIM% --version > smoke-out.txt
if not "%ERRORLEVEL%"=="0" (echo pack smoke ^(cmd^): %SHIM% --version exited %ERRORLEVEL% 1>&2& exit /b 1)
set "OUT="
for /f "usebackq delims=" %%L in ("smoke-out.txt") do set "OUT=%%L"
if not "%OUT%"=="%V%" (echo pack smoke ^(cmd^): %SHIM% --version printed "%OUT%", expected "%V%" 1>&2& exit /b 1)

call %SHIM% --help > smoke-out.txt
if not "%ERRORLEVEL%"=="0" (echo pack smoke ^(cmd^): %SHIM% --help exited %ERRORLEVEL% 1>&2& exit /b 1)
findstr /l /c:"ai-4-snow guide" smoke-out.txt > nul || (echo pack smoke ^(cmd^): %SHIM% --help lacks the command list 1>&2& exit /b 1)

call %SHIM% guide > smoke-out.txt
if not "%ERRORLEVEL%"=="0" (echo pack smoke ^(cmd^): %SHIM% guide exited %ERRORLEVEL% 1>&2& exit /b 1)
findstr /b /l /c:"<!-- ai-4-snow v%V% -->" smoke-out.txt > nul || (echo pack smoke ^(cmd^): %SHIM% guide lacks its version marker 1>&2& exit /b 1)

call %SHIM% instances > smoke-out.txt
if not "%ERRORLEVEL%"=="0" (echo pack smoke ^(cmd^): %SHIM% instances exited %ERRORLEVEL% 1>&2& exit /b 1)
findstr /l /c:"\"instances\":[]}" smoke-out.txt > nul || (echo pack smoke ^(cmd^): %SHIM% instances did not print an empty list 1>&2& exit /b 1)

call %SHIM% --no-such-option > smoke-out.txt 2> nul
if not "%ERRORLEVEL%"=="64" (echo pack smoke ^(cmd^): %SHIM% with an unknown option exited %ERRORLEVEL%, expected 64 1>&2& exit /b 1)
findstr /l /c:"\"failure\":\"usage\"" smoke-out.txt > nul || (echo pack smoke ^(cmd^): %SHIM% with an unknown option printed no usage failure 1>&2& exit /b 1)

del smoke-out.txt
echo pack smoke (cmd): %SHIM% --version, --help, guide, instances and exit 64 ok
exit /b 0
