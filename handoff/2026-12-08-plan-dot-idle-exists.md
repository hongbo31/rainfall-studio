# 计划中心空闲 DOT 状态存在性检查（2026-12-08）

## 原因与改动

计划中心每秒调度；没有活动 DOT 运行时每 3 秒会调用 `planDotStatus()`，只为判断是否存在旧请求，却先解析全部历史请求和关联记录。关联历史增长后，没有可处理请求也持续占用 Core。

`src/core/plan-center-integration.ts` 现在先检查现有收件箱配置，再用 `src/core/database.ts` 的主键索引 `EXISTS` 查询是否有任一 DOT 请求。只有无配置且无历史请求时才跳过完整状态构造；有配置或有旧请求仍执行原同步和桥接导出，保留迟到回执对账。没有新增表或持久化格式，浏览器预览和 Windows 客户端共用 Core。

涉及文件：上述两个 Core 模块、`tests/performance/plan-dot-idle-exists.test.mjs`、性能方案、项目台账和交接。所有验证使用隔离合成库，未读写正式作品或配置。

## 验证

- 10,000 条历史关联记录且没有请求或配置：主键存在性检查 P95 0.03ms，空闲 tick 对 DOT 请求与关联历史均无全量读取。
- 有配置、存在历史请求的两个分支仍进入回执对账；主键探针不依赖新增索引，模拟延迟索引迁移仍正确。专项 3/3 通过。
- 合并相关性能测试 12/12、TypeScript、原有离线生产流程回归 56/56、隔离 Desktop 构建通过；同份构建的十倍 Browser HTTP 与隐藏 Electron 旅程均通过。报告位于源码同级 `rainfall-studio-build/performance-20261208-production-dot/`。
- 正式库、可见客户端及新版托管 GitHub Actions 尚未验收。

## 后续与回退

正式库可访问后只读核对历史请求和关联数量，并在可见双端验收迟到回执状态。回退可恢复 `tickPlanCenter()` 原 `planDotStatus(s).requests.length` 分支；主键存在性方法无需迁移，保留也不改变数据。
