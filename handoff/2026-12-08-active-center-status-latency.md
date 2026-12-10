# 计划与任务活动状态可见延迟（2026-12-08）

## 原因与修改

性能方案要求本地状态变化到可见页面 P95 不超过 2 秒。计划/任务列表前轮改为数据库修订号探针，但仍每 4 秒核对一次；外部调度刚改变状态时，页面可能迟到下一轮。`src/renderer/use-plan-center-data.ts` 与 `src/renderer/pages/PublishCenter.tsx` 现将可见列表探针间隔设为 1 秒，未变化时继续跳过整页读取。计划执行详情打开时也每秒核对，任务展开的活动进度每秒核对，非活动进度仍 4 秒。

回归揭示计划详情含下载文件回收等非数据库状态，不能用全局数据库修订号判断其内容不变；执行详情和展开进度保留完整读取，避免漏掉文件状态。`tests/plan-workflow-ui.test.mjs` 中模拟数据库阶段变化时同步增加修订号，保留外部文件回收变化不增加修订号的用例。

`scripts/performance/benchmark-browser-http-journey.mjs` 新增 `--active-status-poll`（需配合 `--task-controls`）：既有按钮操作结束后，从原始本地桥接启动和停止任务，测量 Core 确认到任务列表显示新状态的时间，分别要求不超过 2 秒。Windows 性能工作流候选旅程启用该参数；运行方式记于 `scripts/performance/README.md`。业务 Renderer 被浏览器和 Windows 客户端共用。

## 验证

- 10 倍合成数据的真实 Browser HTTP 旅程，外部启动确认到“停止”按钮可见为 1,349.2ms，外部停止确认到“立即执行”可见为 830.4ms；计划/任务空闲 5.2 秒各 5 次修订号请求、0 次整页请求。任务控制、选择器、状态筛选、历史、素材导出的完整旅程通过。报告 `../rainfall-studio-build/performance-active-status-20261208/browser-full-final-10x.json`。
- 上一版 4 秒轮询构建使用相同主动状态探针，在“外部状态可见”阶段超时并按预期失败；日志 `../rainfall-studio-build/performance-active-status-20261208/browser-active-status-prior.log`。此反向结果只证明旧构建无法通过新门禁，不当作精确延迟测量。
- 当前隔离构建的 10 倍隐藏 Electron 绝对预算通过，计划/任务导航 P95 为 386.9/352.6ms；与上一同源构建比较 35/35 项通过。计划工作流 UI 11/11，任务范围 UI 13/13，TypeScript 和隔离 Desktop 构建通过。

## 边界与回退

此次 2 秒实测覆盖任务列表的外部启动/停止；计划列表和展开详情的可见延迟尚未做独立真实 IPC 测量。高频执行详情仍可能读取文件，后续需观察真实库中的 I/O 成本。GitHub Actions 托管运行、正式数据根和可见客户端未验；当前 Windows 用户缺少 `verified-desktop.json`，未猜测 dataRoot，也未启动可见应用。若实际库出现过高空闲开销，可将列表间隔恢复 4 秒，或针对非数据库详情单独增加安全的变更信号；回退无需数据迁移。
