# 任务中心展开进度改为单任务读取

**日期：**2026-12-02  
**范围：**性能治理 RF-032，任务中心 Renderer/Core/IPC

## 原因

任务中心把 `expandedTaskId` 放入 `publicationTasks.list` 查询键。展开或收起一个任务会触发整份任务 dashboard 重新读取；若用户保持展开，列表的 4 秒自动轮询还会持续将所有任务、计划和单个展开任务的进度聚合放在同一请求内。该查询不随全量任务数线性减少工作。

## 改动

- 新增只读 `publicationTasks.progress`，按一个 task ID 找到其当前 dashboard run，仅读取关联计划、run、item、stage 和 publication 进度。
- 新增 `PublicationTaskService.dashboardTask()`，利用 taskId 定向 run 索引取单任务，不读取整份任务定义或 run 历史。
- 对任务关联计划使用点查；不再为展开进度枚举全部 Plan Center 计划。
- Renderer 的 `publicationTasks.list` 轮询键不再依赖展开项；展开进度使用独立查询与错误重试。保存、启动、停止等操作刷新 dashboard 和当前展开进度。
- 新读取方法进入 IPC 并发读取通道和离线验收只读白名单。旧 `publicationTasks.list({expandedTaskId})` 仍可用，保留旧 Browser/调用方兼容。
- Renderer 与 Electron 合成 journey 均加入展开详情的 RPC 检查，且使用临时合成数据。

## 涉及文件

- `src/shared/publication-tasks.ts`
- `src/shared/offline-acceptance.ts`
- `src/core/publication-tasks.ts`
- `src/core/publication-task-integration.ts`
- `src/core/index.ts`
- `src/renderer/pages/PublishCenter.tsx`
- `scripts/performance/benchmark-renderer-journey.mjs`
- `scripts/performance/benchmark-electron-journey.mjs`
- `tests/publication-tasks.test.mjs`
- `scripts/performance/README.md`
- 本交接、`handoff/PROJECT-HANDOFF.md`、`docs/project/board.md` 与性能治理方案

## 验证结果

- 合成 5,000 条计划定义，展开目标任务 30 次；最终复测 P95 约 **0.28 ms**，全量计划前缀扫描次数 **0**。新增专项断言通过。
- 本轮定向命令：新专项测试及历史快照/12 计划阶段读取兼容用例 3/3 通过；Core 任务历史、Renderer 查询调度及离线白名单 13/13 通过。
- 1,000 任务/计划 Chromium headless：最终复测展开详情约 **76.1 ms**；RPC 仅一次 `publicationTasks.progress`，没有因展开而触发携带 `expandedTaskId` 的 dashboard 重读；全页首屏 P95 计划约 **416.7 ms**、任务约 **366.1 ms**，搜索 P95 约 **10.4/9.7 ms**。
- 1,000 任务/计划隔离 Electron journey：进程内 Main/Core progress RPC P95 约 **1.8/1.5 ms**、Core 队列等待约 **0 ms**；任务列表 Main/Core RPC P95 约 **65.7/62.6 ms**。隐藏窗口页面展开测得约 **2.1 秒**，仅作诊断；隐藏帧节流使该数值不能代表可视窗口点击体验。
- 隔离 Desktop Main/preload/Core/Renderer build 成功；构建位于 `../rainfall-studio-build/performance-task-progress-20261202-r2/desktop`。
- 最终报告：`../rainfall-studio-build/performance-task-progress-20261202-r2/renderer-journey.json`、`../rainfall-studio-build/performance-task-progress-20261202-r2/electron-journey.json`。

## 未验证与限制

- 全仓 `tsc --noEmit` 仍有 `src/main/plan-pule.ts` 既有 3 个 `creationMode` 类型错误；本轮没有改该文件。
- 本轮单独运行 `tests/publication-tasks.test.mjs` 为 35/46，通过新专项测试；另 11 项任务调度/恢复相关断言失败。未做干净基线对照，因此不把它们归因到本轮，也不宣称整套任务逻辑回归通过。加上离线验收 3 项及 Renderer 查询调度 9 项后，组合命令为 47/58。
- 未读取真实作品数据库、未启动可视客户端/浏览器、未触发 GitHub CI、未更新桌面指针。只验证合成数据和 headless Electron。
- 旧版 Browser 或第三方调用继续使用 `publicationTasks.list({expandedTaskId})` 时仍走兼容旧路径；新的官方 Renderer 改为进度单读。

## 回退

这是纯读取/渲染调整，没有数据库迁移。若出现兼容问题，可只撤销上述 IPC/Renderer/query/test 文件的本轮差异，并恢复原 `publicationTasks.list({expandedTaskId})` 调用；不要重置整个工作区或删除用户数据。需同步修订本交接、项目台账和性能方案。
