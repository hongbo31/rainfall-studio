# 专辑操作轮询分层（2026-12-08）

## 原因与改动

计划中心展开专辑操作时，原组件每 4 秒同时读取本次操作状态、每个已启用账号的专辑目录和能力。目录与能力通常不随操作状态每 4 秒变化，却持续占用 Renderer 查询调度、IPC 和 Core 读取资源。

- `src/renderer/components/PlanAlbumOperations.tsx` 将状态与目标资料分开刷新：可见页面每 4 秒只自动读取 `planAlbums.status`，每 30 秒读取 `planAlbums.catalog` 和 `planAlbums.capabilities`。首次打开、目标切换、操作落库后及手动点击“刷新专辑状态”仍读取全部；页面隐藏时暂停自动请求，恢复可见立即刷新全部。
- 状态和目标资料各有独立的请求代次，避免较慢的目录响应覆盖新目标，或因状态轮询使目录结果被误丢弃。浏览器版和 Windows 客户端使用同一 Renderer 组件与 Core 接口，现有数据格式不变。
- `tests/performance/plan-album-poll-scope-ui.test.mjs` 用无头 Chromium 假时钟检查 4 秒、30 秒、手动刷新、隐藏和恢复的请求范围。单目标在连续可见的 120 秒内，定时请求理论上由原 90 次降为 38 次；不计首次、手动操作和调度去重，这只是调用次数，不是实际延迟改善的测量。

## 验证

- 新组件专项 1/1 通过；全仓 TypeScript `--noEmit` 通过；隔离 `scripts/build-desktop.mjs` 通过，产物在 `../rainfall-studio-build/performance-album-poll-20261208/desktop`。
- 同产物的 10 倍无头 Browser HTTP 旅程通过：10,000 计划、10,000 任务、30,000 发布回执；计划/任务首次进入 437.8/352.1ms，冷发布历史 634.7ms，报告 `../rainfall-studio-build/performance-album-poll-20261208/browser-10x.json`。
- 同产物的 10 倍隐藏 Electron 旅程通过：计划/任务派发 p95 31.5/44.8ms，Main/Core RPC p95 23.8/23.1ms，Core 队列等待 p95 0ms，tick p95 7.3ms；报告 `../rainfall-studio-build/performance-album-poll-20261208/electron-10x.json`。隐藏窗口仍非可视桌面验收，旅程没有专门测量专辑面板的用户可见耗时。
- 既有 `tests/plan-workflow-ui.test.mjs` 9/10 通过；失败项在 AI 作词节点测试期待 2 个下拉框，而当前组件只提供 1 个，发生于专辑面板之外。未改动该业务配置。

## 未验证与后续

当前 `%LOCALAPPDATA%\RainfallStudioLauncher\verified-desktop.json` 不存在；未打开正式作品库或可见客户端，未启动实际平台操作，未切换桌面入口。GitHub 托管 CI 尚未运行。恢复目录/能力信息最迟受 30 秒自动刷新影响，手动刷新和返回可见会立即核对。继续排查其他已挂载组件的重复轮询，并在有正式数据入口且获得可见验收许可时测真实页面；修复或更新 AI 作词节点的旧 UI 测试。

回退本轮只需撤销 `PlanAlbumOperations.tsx` 的轮询分层、隐藏页门禁和新增刷新按钮，移除对应性能专项；Core、数据表和正式资料无需迁移。
