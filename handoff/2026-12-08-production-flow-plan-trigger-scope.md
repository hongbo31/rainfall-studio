# 生产工作流计划与触发定向读取（2026-12-08）

## 原因与改动

上一轮已将每秒 `tick()` 的待执行运行读取限域，但仍每秒解析全部历史计划。活动计划每次 `trigger()` 也两次解析全部历史运行，分别判断请求幂等和每日次数；历史库增长后，这些检查会持续占用 Core。

`src/core/database.ts` 为启用的生产计划增加部分索引和查询。SQL 只做 `enabled` 真值预筛，涵盖旧记录的非布尔真值；`src/core/production-flow.ts` 继续用原 JavaScript 条件判断授权修订、计划归属和托管状态。`trigger()` 改为按请求号读取第一条旧运行，按计划 ID 与计划时区日期计数；两次读取保持在原 SQLite 事务内。查询仅匹配 JSON 文本字段以对应原 JavaScript 严格比较；失败、阻塞和已完成运行都计入每日次数。大旧库的新增索引沿用后台建立和无索引回退机制。

浏览器预览和 Windows 客户端共用 Core 调度。已有 SQLite 行和 IPC 格式未变；测试只用内存合成库，没有访问正式作品库。

涉及文件：`src/core/database.ts`、`src/core/production-flow.ts`、`tests/performance/production-flow-plan-scope.test.mjs`、`tests/performance/production-flow-trigger-scope.test.mjs`，以及本交接、项目台账和性能方案。

## 验证

- 10,000 条禁用计划：全量计划读取 P95 约 7.79ms，限域读取约 0.18ms，`tick()` P95 约 0.30ms。专项覆盖旧非布尔真值、顺序、状态翻转、授权与归属、索引延迟回退。
- 10,000 条无关运行：请求去重 P95 约 9.51→0.16ms，每日计数约 9.10→0.22ms。专项覆盖同请求号首条旧记录、冲突、失败/阻塞计数、计划时区日界、旧数值字段和索引延迟回退。
- 两项专项和上一轮待执行运行专项合计 3/3；合并相关性能测试 12/12、TypeScript、隔离 Desktop 构建通过。原有离线生产流程回归 56/56 通过；同份构建的十倍 Browser HTTP 与隐藏 Electron 旅程均通过，样本各含 10,000 个计划和任务。报告在源码同级 `rainfall-studio-build/performance-20261208-production-dot/`。

## 后续与回退

正式库规模、可见客户端和托管性能 CI 尚未验收。回退时恢复 `tick()` 的原全量计划过滤与 `trigger()` 两处全量运行筛选，保留索引也不会改变数据；不要回退上一轮待执行运行和无用返回的优化。
