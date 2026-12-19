# Windows 安装版自动更新

截图中的 preview.31 通过开发入口运行，现有 Squirrel 更新器只接入具备 Update.exe 和 HTTPS 更新源的 Windows 安装版。自动检查沿用安装包原有的服务器、差分校验、完整包回退和下载进度。

- `src/main/app-updater.ts`、`src/main/bootstrap.ts`：安装版启用 Main 定时检查，首次约 15 秒，之后每 6 小时。手动和自动检查共用进行中的下载，并从最近一次检查计算下次时间。退出时停止计时。发布源未配置、开发版、便携版和离线验收保持各自原运行方式。
- `src/shared/app-update.ts`、`src/renderer/components/SoftwareUpdateSettings.tsx`：客户端更新页显示后台检查、下载进度和下次启动时自动应用状态。手动检查与「重启并更新」入口保留。自动更新下载完成后沿用 Squirrel 的正常启动应用机制，现有创作任务和页面无需中断。[Electron 更新生命周期](https://www.electronjs.org/docs/latest/api/auto-updater#event-update-downloaded)
- `tests/app-updater.test.mjs`、`tests/app-updater-ui.test.mjs`：覆盖开机首次检查、周期检查、手动并发、失败后重新检查、退出停表、开发版限制、下载就绪与无头界面更新状态。

C、E 两检出 TypeScript 和安装更新定向回归通过，E 检出共 42 项、C 检出 12 项。E 的 Windows Main、preload、Core、浏览器工作台共用渲染层后台构建通过，快照 `source-f9a82039`。本次使用模拟 Squirrel 事件及无头界面，尚未将该候选制成公开安装版或从真实客户端拉新包，也未切换桌面入口。无头界面已验证开发模式的更新提示，实际自动安装由发布后的 Windows 安装版使用。回退时撤销 Main 计时和界面状态、回归后重建，现有作品库无需迁移。
