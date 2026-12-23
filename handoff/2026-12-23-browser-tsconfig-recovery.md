# 浏览器入口配置恢复（2026-12-23）

用户截图显示 `Start-Rainfall-Browser.bat` 启动时，共用 PowerShell 入口复制源快照所需的 `tsconfig.json` 失败。Git 状态确认该配置从当前工作树缺失。仅从 Git 索引恢复该文件，原始字节的 Git 对象哈希与索引一致。保留启动脚本及其他工作树改动。

在同级目录使用隔离源码、运行工作区和编译缓存，从原名 BAT 的 `-BuildOnly` 入口重新生成浏览器快照。核对快照中配置的 SHA-256 和 TypeScript 检查，确认 Main、preload、Core 和界面构建成功。验收沿用已验证依赖，通过只读依赖目录复用，未运行生产浏览器入口或接触生产库。[验收日志](E:/WYX/wyx/rainfall-studio-build/browser-config-recovery-20261223-084516)

同一构建产物在独立库通过浏览器 HTTP 与 Windows 隐藏窗口烟测。深层快照首次出现 Chromium 缓存路径长度警告，短路径隔离复验两端通过且无该警告。

生产入口仍为原 `Start-Rainfall-Browser.bat`。无需切换 Windows 已交付版本。本次恢复范围只有 Git 已跟踪的 `tsconfig.json`，旧快照和运行实例保留。
