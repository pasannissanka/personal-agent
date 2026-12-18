@echo off
rem Builds dist\hnsqlite.native with MSVC. Usage: build-msvc.cmd x64|arm64
setlocal
cd /d "%~dp0"
for /f "usebackq delims=" %%i in (`"%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe" -latest -products * -property installationPath`) do set VS=%%i
call "%VS%\VC\Auxiliary\Build\vcvarsall.bat" %1 || exit /b 1
if not exist dist mkdir dist
cl /nologo /O2 /LD /Ivendor\sqlite3mc /Ivendor /DSQLITE_ENABLE_FTS5 /DSQLITE_THREADSAFE=1 /DSQLITE_VEC_STATIC /DSQLITE_EXTRA_INIT=hn_extra_init "/DSQLITE_API=__declspec(dllexport)" /DSQLITE_CORE hn_sqlite.c vendor\sqlite-vec.c /Fe:dist\hnsqlite.dll || exit /b 1
copy /y dist\hnsqlite.dll dist\hnsqlite.native >nul
