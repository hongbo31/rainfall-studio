# 生产工作流每秒调度读取限域（2026-12-08）

## 原因与改动

`Studio.tick()` 在生产模式每秒调用 `ProductionFlowService.tick()`。此前它读取全部旧计划和全部历史运行，再在末尾调用无人使用的 `list()`，第二次读取全部计划/运行并读取全部发生记录。历史增长后，即使没有待执行运行，每秒仍解析大量 JSON。

`src/core/production-flow.ts` 去掉无用的全量返回，并把 `ready/waiting` 运行改用 `src/core/database.ts` 的 `productionFlowRunnableRuns()`。后者使用部分索引，只解析待执行运行，保持原先的 rowid 顺序。新增索引遵守既有大旧库后台迁移机制；索引尚未建好时 `prepare()` 去掉索引提示并用同一条件回退，结果保持一致。计划仍走原有 JS 过滤，避免旧库中非布尔字段改变判定语义。

浏览器预览和 Windows 客户端共用 Core 调度；IPC 数据格式及已存在的记录结构未变。只读和测试均使用合成数据，未读取或修改正式作品库。

## 验证

- `tests/performance/production-flow-tick-scope.test.mjs` 在 10,000 条已结束运行、2 条待执行运行的内存库中验证：调度不再全读历史运行或发生记录；EXPLAIN 命中新部分索引；状态变化及模拟索引延迟期间的回退结果一致。30 次采样：全量运行读取 P95 6.79ms，限域读取 0.21ms，`tick()` P95/P99 0.15/0.16ms，均低于现有 Core tick 的 50/100ms 预算。
- 全仓 TypeScript 检查通过；离线生产流程 E2E 2/2 通过。E2E 第一次缺少隔离 `ffprobe` 工具导致夹具失败，补齐本机工具后重跑通过；不是本次调度逻辑错误。
- 正式库、可见浏览器与 Windows 客户端、托管 GitHub Actions 尚未验收；该合成样本不代表官网和模型等待耗时。

## 后续与回退

旧计划数量增长时的每秒筛选已在[后续交接](2026-12-08-production-flow-plan-trigger-scope.md)限域，同时保留 JavaScript 严格判断。已验收桌面指针恢复后仍需只读核对正式库规模。若仅回退本轮待执行运行优化，恢复原 `rows('run')` 过滤与末尾 `return this.list()`，删除对应查询方法；新增部分索引可保留，不改变数据格式。
