@echo off
chcp 65001 >nul
cd /d "%~dp0"
title 方块盒子皮肤站
echo ============================================
echo   方块盒子皮肤站
echo   网页：http://127.0.0.1:3211
echo   论坛：http://127.0.0.1:3210（需先启动论坛）
echo ============================================
echo.
node --disable-warning=ExperimentalWarning server/index.js
echo.
echo 服务已退出。按任意键关闭窗口。
pause >nul
