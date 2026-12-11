# 计划中心按已配置发布平台筛选（2026-12-11）

妙响计划外层的 `workflow.platform` 保存创作流程的平台标识 `qishui`。新增和编辑窗口的发布选择保存于 `workflow.qishuiStudio.publication.platform`。原列表查询读取外层字段，导致选番茄音乐的妙响计划在番茄筛选下缺失，也可能被归到汽水音乐。

- `src/core/database.ts` 在 SQLite 查询中按妙响发布设置筛选，计数与分页使用同一个条件。未存发布设置的早期妙响计划按汽水默认值处理。常规计划继续根据已配置的平台、发布节点和旧发布目标查找。
- `tests/performance/plan-center-dashboard-page.test.mjs` 覆盖番茄、咪咕、汽水归属，名称与平台组合、编辑目标后的结果和历史缺省值。
- 13 项定向测试、TypeScript 检查、差异检查和后台构建通过。浏览器与 Windows 客户端共用 Core 查询。后台构建快照 `source-e88090e1`，指纹 `7c88d2ce`。Windows 原生窗口未验收，正式数据和桌面入口未改动。
- 需要回退时撤销筛选分支和相关回归断言，无数据迁移。
