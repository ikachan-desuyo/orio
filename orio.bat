@echo off
rem Orio wo kidou suru. folder wo watasu to, sono basho wo hiraku
if not exist "%~dp0node_modules\electron\dist\electron.exe" (
  pushd "%~dp0"
  call npm install
  call node node_modules\electron\install.js
  popd
)
if not exist "%~dp0dist\main.cjs" (
  pushd "%~dp0"
  call node build.mjs
  popd
)
start "" "%~dp0node_modules\electron\dist\electron.exe" "%~dp0." %*
