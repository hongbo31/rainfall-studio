# 创作中心隐藏页任务轮询（2026-12-08）

## 原因与改动

当前已挂载的创作中心 `CreationWorkspace` 在生产模式每 4 秒读取 `creationTasks.taskStatus`，窗口或标签页隐藏时也继续执行。查询虽已按任务状态范围收窄，长期隐藏仍产生不必要的 Renderer 调度、IPC 和 Core 读取。

- `src/renderer/components/CreationWorkspace.tsx` 保留可见时的 4 秒状态刷新；隐藏时不发起初始或周期读取，恢复可见立即核对。已有 in-flight 防重和任务版本核对保持不变。浏览器版与 Windows 客户端共用此组件和读取接口，不更改数据格式或任务调度。
- `tests/creation-work-detail.test.mjs` 在现有完整创作中心流程中记录真实组件的任务状态 RPC 次数，验证隐藏超过一个周期不再读取，恢复可见立即补读。此用例已纳入 `.github/workflows/performance-regression.yml` 的创作中心检查步骤。

## 验证

- 原用例修改前 1/1 通过；新增隐藏/恢复断言后仍为 1/1 通过。全仓 TypeScript `--noEmit` 和隔离 Desktop build 通过。
- 同产物的 10 倍无头 Browser HTTP 旅程通过：10,000 计划、10,000 任务、30,000 发布回执；计划/任务首次进入 437.0/351.3ms，历史冷读 633.8ms。报告 `../rainfall-studio-build/performance-creation-hidden-poll-20261208/browser-10x.json`。
- 同产物的 10 倍隐藏 Electron 旅程通过：计划/任务派发 p95 27.2/14.0ms，Main/Core RPC p95 17.9/17.6ms，Core 队列等待 p95 0ms，tick p95 3.4ms。报告 `../rainfall-studio-build/performance-creation-hidden-poll-20261208/electron-10x.json`。两个旅程没有专门打开创作中心；直接功能验证来自 Chromium UI 用例。

## 限制与回退

当前 `%LOCALAPPDATA%\RainfallStudioLauncher\verified-desktop.json` 不存在；未打开正式作品库或可见客户端，未运行收费生成，未切换桌面入口。GitHub 托管 CI 尚未运行。窗口恢复可见时会立即刷新；隐藏期间任务仍由 Core 正常执行，用户回来后获取最新结果。

回退仅需移除 `CreationWorkspace.tsx` 的可见状态判断和事件监听，并移除测试的隐藏/恢复断言；无需迁移数据。继续核查其他已挂载页面的高频请求和真实可见页面延迟。
