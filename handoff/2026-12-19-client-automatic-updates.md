# Windows 安装版自动更新

截图中的 preview.31 通过开发入口运行，现有 Squirrel 更新器只接入具备 Update.exe 和 HTTPS 更新源的 Windows 安装版。自动检查沿用安装包原有的服务器、差分校验、完整包回退和下载进度。

- `src/main/app-updater.ts`、`src/main/bootstrap.ts`：安装版启用 Main 定时检查，首次约 15 秒，之后每 6 小时。手动和自动检查共用进行中的下载，并从最近一次检查计算下次时间。退出时停止计时。发布源未配置、开发版、便携版和离线验收保持各自原运行方式。
- `src/shared/app-update.ts`、`src/renderer/components/SoftwareUpdateSettings.tsx`：客户端更新页显示后台检查、下载进度和下次启动时自动应用状态。手动检查与「重启并更新」入口保留。自动更新下载完成后沿用 Squirrel 的正常启动应用机制，现有创作任务和页面无需中断。[Electron 更新生命周期](https://www.electronjs.org/docs/latest/api/auto-updater#event-update-downloaded)
- `tests/app-updater.test.mjs`、`tests/app-updater-ui.test.mjs`：覆盖开机首次检查、周期检查、手动并发、失败后重新检查、退出停表、开发版限制、下载就绪与无头界面更新状态。

C、E 两检出 TypeScript 和安装更新定向回归通过，E 检出共 42 项、C 检出 12 项。E 的 Windows Main、preload、Core、浏览器工作台共用渲染层后台构建通过，快照 `source-f9a82039`。本次使用模拟 Squirrel 事件及无头界面，尚未将该候选制成公开安装版或从真实客户端拉新包，也未切换桌面入口。无头界面已验证开发模式的更新提示，实际自动安装由发布后的 Windows 安装版使用。回退时撤销 Main 计时和界面状态、回归后重建，现有作品库无需迁移。

## 2026-12-19 正式发布 preview.45

以远端 main 为基线在隔离检出仅合入更新实现、对应测试和版本号。源码 `ba0f85c90212eabc0c4d87b52f231a36c3fbd94f`。Windows 安装包通过 3,566 项载荷清单校验和随包运行组件验证，并用公开 preview.40 重建差分确认新包内容。正式目录发布了安装器、完整包、差分包、RELEASES、差分索引及对应校验件共 10 个文件。正式 Latest 于北京时间 20:22:52 切至 preview.45，公开源的 RELEASES、差分索引、2,513,567 字节差分文件的 SHA-256 与发布记录一致。[正式发布](https://github.com/hongbo31/rainfall-studio/releases/tag/v0.12.0-preview.45) [Windows 构建与草稿校验](https://github.com/hongbo31/rainfall-studio/actions/runs/50485925288)

正式 preview.40 在隔离隐藏窗口启动后没有自动检查，首次接收含新功能的版本前，需使用一次「检查更新」。验收使用独立数据根、安装目录及测试注册表，现用开发工作台进程未重启。首轮验证成功从正式源下载差分，但原隔离目录过深导致 Squirrel 应用差分时回退到完整包；后续使用短路径复验。

### 正式更新源 Windows 后台验收

- 以公开完整包安装隔离的 preview.40。启动后观察到自动检查未启用，点一次「检查更新」后从正式源取得 2,513,567 字节差分包，并在继续运行旧版时进入已下载状态。正常退出后使用 Squirrel 的安装版启动入口，实际进入 preview.45。首次验收脚本将本地重建包误要求为带 `-full` 后缀，后续按 Squirrel 实际包名复验启动入口通过。
- 以 preview.40 的版本号、包缓存与安装路径，装入含新检查机制的应用代码，模拟已拥有自动检查的旧版。隔离客户端启动后自行检查、下载正式差分包，下载期间旧版继续运行，正常退出后经同一安装版启动入口进入 preview.45。
- 正式 preview.45 在同一更新源自动检查，返回已是最新。实际用户工作台进程 82860 保持运行，隔离测试使用模拟库。测试目录的临时短路径映射已解除。
- 验收记录位于构建目录 `rf45-native-update-qa/acceptance-summary.json`，正式更新源校验位于 `release-preview45-auto-update/public-feed-check.json`。早于该功能的公开安装版首次从正式源升级需要手动检查。可继续使用已核验的旧版安装器进行隔离回退，正式发布入口切换和本机在用版本切换需按桌面交付规程执行。
