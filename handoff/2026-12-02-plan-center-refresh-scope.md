# Plan Center 页面操作刷新范围（2026-12-02）

## 原因

只读打开计划详情时，`PlanCenter.act()` 在读取计划后还会刷新 dashboard、history 和 run detail。保存计划虽然已显式刷新 dashboard，通用操作包装器仍会再触发一次全量刷新。执行、重试、删除等操作也会额外读取不相关数据域；新选中 run 后，history/run 查询本身会随 query key 改变自动加载。

## 改动

- `src/renderer/pages/PlanCenter.tsx`：将通用操作刷新范围分为 `all`、`dashboard-history`、`dashboard`、`none`。只读打开详情、打开编辑、打开诊断、导出 dot 清单、刷新模型目录和保存（保存逻辑内已刷新 dashboard）不再重复刷新；列表触发执行、删除只刷新计划列表；详情内恢复/重新生成刷新计划列表与当前历史，运行详情随 runId 自动加载；其他阶段状态命令保留完整刷新。
- `scripts/performance/benchmark-renderer-journey.mjs`：扩展 1,000 计划/任务的 Chromium 合成旅程，打开计划详情并断言该操作不再发起无关 dashboard RPC，同时报告调用序列和耗时。数据由隔离假 bridge 提供。

## 验证

- Chromium 1,000 行合成旅程通过：计划/任务中心 ready P95 470.1/370.0ms，搜索 P95 8.9/10.8ms。打开详情耗时 113.5ms，调用仅为 `planCenter.read` 和 `planCenter.history`，无 dashboard 读取。
- 性能与 Renderer 调度回归共 43 项，42 通过、1 项因 Windows 主机策略禁止文件 symlink 而跳过。
- 隔离 Desktop Main/preload/Core/Renderer 构建通过：`../rainfall-studio-build/performance-plan-center-refresh-20261202/desktop`。
- 隐藏 Electron 的 1,000 项合成 journey 通过：Main/Core 汇总 RPC P95 63.7/60.8ms，Core queue wait P95 0ms；Main/Core 的计划列表 P95 28.9/23.0ms，任务列表 P95 64.3/61.3ms。隐藏窗口 click/frame 约 2–3 秒受 frame throttling，只作为诊断，不代表可视交互体验。
- 全仓 `tsc --noEmit` 仍被既有 `src/main/plan-pule.ts` 类型错误阻断：第 76、128 行的可选 `creationMode` 未收窄，以及第 334 行缺少 `PulePageInput.creationMode`。这些与本轮 Renderer 刷新范围无关；Renderer 与 Desktop bundler 构建均通过。

报告：`../rainfall-studio-build/performance-plan-center-refresh-20261202/renderer-journey.json`、`../rainfall-studio-build/performance-plan-center-refresh-20261202/electron-journey-final.json`。

## 影响与未验证

只减少本地查询和 IPC 调用，不更改计划、执行状态、刷新 cadence 或数据格式。浏览器 journey 使用合成假 bridge，Electron journey 使用隔离模拟库；未读取生产作品库/账号配置，未启动可见客户端、未切换桌面入口或触发 GitHub Actions。可视 Windows Browser/Electron 交互仍待授权验收。

## 回退

若需要恢复旧刷新行为，只在 `PlanCenter.tsx` 将相关 `refreshScope` 改回默认 `all`，并移除 Chromium journey 中的详情 RPC 检查。无需数据库回滚，不涉及用户数据。
