@echo off
setlocal
cd /d "%~dp0"

where bun >nul 2>nul
if errorlevel 1 (
  echo [团队邮箱管家] 未检测到 Bun。
  echo 请先安装 Bun：https://bun.sh/
  pause
  exit /b 1
)

echo [团队邮箱管家] 正在启动本机服务...
start "" cmd /c "timeout /t 2 /nobreak >nul & start http://127.0.0.1:8788"
bun run start

echo.
echo 服务已停止。
pause
