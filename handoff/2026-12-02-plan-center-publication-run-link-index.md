# Plan Center 发布记录按执行批次读取（2026-12-02）

## 原因

Plan Center run detail 传入 `runId` 时，`planPublicationStatus` 原先仍调用 settings 前缀读取，再在应用层过滤 `$.value.runId`。发布记录越多，打开一次执行详情要解析的历史 JSON 越多。

## 改动

- `src/core/database.ts`：增加可重建的 partial expression index `settings_plan_publication_run_idx`，并新增按 runId 精确读取的 Repository 方法；查询持续报告 SQL/JSON 耗时。
- `src/core/plan-center-publication.ts`：有 runId 时使用定向索引读取；不传 runId 时保留全量状态 API 的原语义。
- `tests/performance/plan-publication-run-read.test.mjs`：在 25,000 条合成发布链接上检查结果等价、SQLite 查询计划、禁止回退到宽前缀过滤，并对定向读取设置 5ms P95 门槛。
- `tests/core-performance.test.mjs`：模拟既有大库延后建索引的窗口，确认缺索引期间定向读取兼容回退，索引完成后可用。

该索引是 additive 且可重建，不迁移或改写发布回执；旧库大表仍按已有后台索引迁移策略构建。

## 验证

- `node --test tests/performance/*.test.mjs tests/core-performance.test.mjs tests/renderer-query-scheduler.test.mjs tests/snapshot-refresh.test.mjs`：在加入派发连续性用例后共 84 项，83 通过、0 失败、1 项因主机策略不允许创建文件 symlink 而跳过。
- 25,000 条合成记录，30 轮有效样本：旧前缀过滤 P95 24.56ms，runId 索引读取 P95 0.20ms。
- `node scripts/build-desktop.mjs` 隔离构建通过，最终候选包含本轮 Core 队列调整，输出 `../rainfall-studio-build/performance-plan-publication-read-20261202/desktop`。未启动客户端。
- `npm` 命令在本环境不可用，因此本轮没有运行 `npm run typecheck`；Desktop bundler build 不代替完整类型检查。

## 影响与未验证

仅缩小 Plan Center 按 runId 读取发布关联记录的 SQL/JSON 范围，不改变上传、发布或回执状态。测试和构建均使用合成/隔离数据；未访问正式作品库、配置、桌面指针或账号数据。没有可视 Browser/Electron 交互验收，也没有触发 GitHub Actions。更大的页面性能治理和“关联计划间隔不超过 3 秒”的真实调度门禁仍待完成。

## 回退

将 `planPublicationStatus` 恢复为 `settingsByPrefix(prefix)` 后过滤，移除 Repository 定向方法、partial index 和本轮两处性能回归；已存在的 SQLite index 可安全保留，不包含业务数据。不要在生产库上为回退执行任何数据删除。
