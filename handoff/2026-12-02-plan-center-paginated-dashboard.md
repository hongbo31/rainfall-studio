# Plan Center 服务端分页 dashboard（2026-12-02）

## 原因

10k 合成计划的阶段追踪显示，Plan Center dashboard 每 4 秒仍把全部计划定义读入并解析：definitions 阶段 P95 约 140–159ms，单次结果返回约 10k 行。Renderer 再做过滤、排序和分页，增加了 SQLite 解码、IPC 序列化、Renderer 工作量与常驻数据量。

## 改动

- `planCenter.dashboard` 增加服务端分页请求：页码和最多 200 字符的查询；默认每页 50。空对象调用仍返回原有全量数组，保留旧调用方兼容。
- Core Repository 对计划标题做 SQL 搜索、计数和页读取，新增按创建时间排序的 partial index；稳定排序以 rowid 作并列顺序。只解析当前页计划和当前页所需运行/阻塞摘要。
- Renderer 改为消费 page/total，搜索变化回到第 1 页；计划详情、编辑等动作继续按需取详情。deep-link 指向后续页时可回查目标计划并恢复其所在页。
- Main IPC 请求 schema 与 Core 共用 page request schema；UI 合成桥接 fixture 也更新为分页数据形状。
- Electron 合成旅程暴露任务中心最初报 `SQLITE_ERROR: no query solution`。根因是 `settingsByIds()` 是通用 Plan Center 实体查找，却强制使用仅包含 plan 定义的 partial index；移除错误 hint 后，plan 和 run 的批量 ID lookup 都回归正常。SQLite 可依据主键选择性查找。

## 涉及文件

`src/shared/plan-center.ts`、`src/shared/schemas.ts`、`src/core/database.ts`、`src/core/plan-center/storage.ts`、`src/core/plan-center-reads.ts`、`src/core/plan-center-integration.ts`、`src/renderer/use-plan-center-data.ts`、`src/renderer/pages/PlanCenter.tsx`、`tests/plan-center.test.mjs`、`tests/plan-workflow-ui.test.mjs`、`tests/performance/plan-center-dashboard-page.test.mjs`、`tests/performance/publication-task-dashboard-page.test.mjs`、相关性能 fixture/runner、`scripts/test-plan-center.mjs`。

## 验证

- `tsc --noEmit` 通过；隔离 Desktop build 输出到 `../rainfall-studio-build/performance-governance-final-20261202/desktop-paginated-final`。
- 10k 合成计划分页门禁通过：每页 50、总数/页码正确、索引及稳定排序检查通过；Core page P95 20.67ms（门槛 50ms）。
- 10k 合成任务分页门禁通过；同时增加 plan/run 通用 ID lookup 回归。任务 page P95 1.54ms。
- 1k Renderer 无头 journey 通过：计划/任务首屏 P95 415/369.3ms，搜索 8.5/286.6ms；详情打开仅读 `planCenter.read` 与 `planCenter.history`，展开任务只读 `publicationTasks.progress`。
- 1k plan/task + 3k 全平台回执的隐藏 Electron journey 通过：任务 page bridge/Main/Core P95 5.3/6.6/6.2ms，队列等待 P95 0ms，Core tick P95 6ms；冷 history bridge 177.4ms、热 P95 53ms。报告：`../rainfall-studio-build/performance-governance-final-20261202/electron-paginated-final-1x.json`；Renderer 报告：`../rainfall-studio-build/performance-governance-final-20261202/renderer-paginated-final.json`。
- Plan Center integration suite 为 30/32。失败仍是独立计划并行任务对账的 `runId` 断言和重启恢复 `RECONCILE_REQUIRED` 断言；未进行 clean-base 对照，不能归因于本轮 dashboard 改动。隐藏窗口 click/DOM 指标受 throttling 影响，本报告不作为可视交互验收。

## 影响与限制

分页索引可重建，不修改用户作品、计划或配置；没有读取真实 dataRoot 或访问客户端当前数据库。旧 dashboard 数组请求保留。状态/详情所需的运行数据仍按当前页计划读取。真实库规模、可视 Browser/Electron、桌面入口切换和 GitHub Actions 未验收。任务页使用的状态筛选依赖动态计划状态，仍需扫描候选任务后过滤；这是任务中心分页现有边界。

## 回退

若需回退 dashboard 分页，只恢复 Renderer 的旧全量 `planCenter.dashboard {}` 消费路径，移除 Main/Core 的 page schema、page Repository 查询和新定义索引。保留 `settingsByIds()` 无 index hint 的通用主键查询，不能恢复对 plan-only partial index 的强制，否则任务中心关联计划及 Plan Center run lookup 会再次出现 `no query solution`。新索引是可重建结构，不需删用户数据。避免整仓 reset/revert，以免覆盖工作区其他在途改动。
