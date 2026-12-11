# 客户端更新下载进度（2026-12-11）

## 原因与实现

旧版只显示下载状态和最长一小时的等待结果，大包下载期间看不到收到的数据。配置中心的「客户端更新」现在显示进度条、百分比、已下载和总大小（KB）以及当前速度（KB/s）。界面约每 1.2 秒刷新。连续 10 秒无新增字节会显示停顿时长。字节全部接收后显示校验和安装准备状态，更新器确认就绪后显示「重启并更新」。

- `src/main/app-update-delta.ts` 和 `src/main/bootstrap.ts` 接入两种下载数据。差分包统计实际写入的字节。整包从发行清单取得包名和总大小，每 500 毫秒观测 Squirrel 正在写入的包文件，忽略旧缓存。整包速度是按落盘增量估算的，清单暂不可读时使用不定进度条。
- `src/main/app-updater.ts` 和 `src/shared/app-update.ts` 将进度挂到现有的更新状态接口。沿用更新器的下载和校验路径，状态结束时停止观测。现有超时与差分回退继续使用。
- `src/renderer/components/SoftwareUpdateSettings.tsx` 和 `src/renderer/ui-system.css` 使用共用组件与主题样式。配置好更新源的 Windows 安装版提供真实进度。浏览器预览与开发运行显示客户端内更新不可用。

## 验证与回退

- `node --test tests/app-updater.test.mjs tests/app-update-delta.test.mjs tests/app-updater-ui.test.mjs` 通过 30 项。覆盖分段写入、旧缓存、下载速率、停顿、校验、安装就绪和浏览器预览状态。
- TypeScript、相关源码差异检查和 `Start-Rainfall-Browser.ps1 -BuildOnly` 后台构建通过。构建快照为 `source-892b1aeb`，指纹为 `5661c746`。Main、preload、Core 和 renderer 均已编译。
- Windows 安装版的真实更新源下载和原生窗口验收尚未执行。当前用户的 `verified-desktop.json` 缺失。本轮没有制作正式安装包、切换桌面入口、重启客户端或触碰正式数据。
- 回退时只撤销本次更新进度相关的下载观测、状态字段、样式和三份对应测试中的改动。无需数据迁移。
