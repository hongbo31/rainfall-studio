# 计划与任务中心分域修订探针（2026-12-08）

## 原因与改动

计划和任务列表已按页读取，但每秒的 `snapshot.revision` 探针使用全库变更号。任何无关的本地后台写入都会使两页重读分页数据，形成持续空转。隔离 10,000 条无关 settings 历史、连续 30 次无关写入的旧行为是计划页和任务页各读取 31 次（含首次）。

`src/core/database.ts` 为当前 SQLite 连接创建 TEMP 计划/任务分域计数和触发器：计划中心记录、任务记录、相关模板及艺人/账号/提示词变化更新相应计数；INSERT、UPDATE、DELETE 都覆盖，事务回滚会撤销计数。每次打开库生成新的 token epoch，避免同一分钟内关闭重开与旧页面缓存碰撞。外部连接的写入由 `PRAGMA data_version` 保守唤醒。

`src/core/studio.ts`、`src/shared/schemas.ts` 让 `snapshot.revision` 接受可选 `scope: plan | task`；无 scope 的旧请求仍用全库版本。`src/renderer/use-plan-center-data.ts` 和 `src/renderer/pages/PublishCenter.tsx` 分别使用计划/任务探针；`src/renderer/main.tsx` 的 Renderer 查询键包含 RPC 入参，使两个 scope 不被合并。浏览器预览和 Windows 客户端共用 Core 与 Renderer，既有数据及 RPC 的无 scope 调用保持兼容。

新增 `tests/performance/center-scoped-revision.test.mjs`，性能工作流自动枚举 `tests/performance/*.test.mjs`，因此新测试进入候选 CI。

## 验证

- 同一 10k 隔离样本、30 次无关写入：计划/任务分页读取由各 31 次降为各 1 次。相关计划、任务、艺人增删改；事务回滚；外部连接写入；关闭重开；RPC 范围与旧调用均覆盖。
- 新专项 5/5、中心 UI 与轮询专项 15/15、旧计划 10k 迁移专项 4/4、`tsc --noEmit` 通过；独立 QA 复核和定向复跑通过。
- 10k 相关设置写入的单次探索性样本约 176→179 ms，不能当作稳定开销或提速结论。
- 最新隔离构建 `../rainfall-studio-build/performance-20261208-center-dot-final/desktop-build`：10 倍 Browser HTTP 与隐藏 Electron 的完整页面旅程、四类各 10k 历史真实 Core tick 均通过，四份报告同目录；两端无可见窗口。Core 冷 tick 约 256/252 ms、热态 P95 1.06/0.76 ms，零错误。

## 未验证、后续与回退

外部连接的无关写入仍会保守触发刷新；当前 TEMP 方案优先保证不漏变化。若要过滤这类写入，须另行设计持久分域计数及跨连接触发器，并测写放大。当前页面详情的文件状态仍按原频率核对。正式数据根的 `verified-desktop.json` 在当前 Windows 用户下不存在，因此未读正式库；未打开可见客户端或更新桌面入口，也未获得新版托管 CI 结果。已有 Electron 旧报告的任务历史夹具版本与本次不同，不能作同口径相对比较，本次只宣告绝对门禁通过。

若出现漏刷新，可先让两页退回无 scope 全库探针；若 TEMP 触发器增加写入成本，再撤销 `initializeCenterRevisions()` 和 scoped token，保留原无 scope RPC。回退后运行本专项、中心 UI 及十倍双端旅程。所有修改和验证只在源码及隔离合成库，未改用户作品、账号、配置或桌面入口。
