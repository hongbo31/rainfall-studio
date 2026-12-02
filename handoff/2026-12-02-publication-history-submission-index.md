# 上传历史腾讯回执关联按索引读取（2026-12-02）

## 原因

歌曲上传历史每 8 秒刷新。腾讯音乐分支原先先读出全部 `unified-publication:v1:` 任务，再为每条有效的 AI 投稿回执过滤整份任务数组；任务与回执积累后，这会产生反复的全量 JSON 解析和 O(回执数 × 任务数) 的匹配工作。

## 改动

- `src/core/database.ts`：新增可重建 partial index `settings_unified_publication_submission_idx`，按投稿任务 ID 与作品 ID 建索引；新增 `unifiedPublicationRowsForSubmissions()`，批量读取精确的投稿/作品对，最多每批 500 对，按原始 rowid 排序。旧库索引尚在后台建立时，现有 `prepare()` 会移除未就绪索引提示并执行兼容查询。
- `src/core/publication-history.ts`：先校验腾讯投稿回执，再一次性按回执的 `(submissionJobId, workId)` 定向读取统一发布任务。保留原来的精确作品匹配、账号名称、目标平台、外部回执以及跨来源去重逻辑；无回执时不再扫描统一发布任务。
- `tests/performance/publication-history-submission-links.test.mjs`：25,000 条无关任务和 100 条目标回执，拒绝统一发布前缀全量读取；校验作品隔离、结果顺序、索引查询计划和 50ms P95 预算。
- `tests/publication-history.test.mjs`：增加 Core 集成回归，验证 Tencent 投稿回执只关联同一 submission/work 对应的目标任务。

## 影响

发布历史按 Tencent 回执数量读取对应的任务关联，不再把全部统一发布任务传入每次 8 秒刷新的 IPC/Core 处理。SQLite 索引是增量、可重建的；不修改作品、回执、账号或配置记录。大数据库的索引仍使用既有后台迁移策略。

## 验证

- 专项索引测试与原提示词元数据测试、发布历史 Headless Chromium 测试：合计 6/6 通过。随后完整 performance suite 为 44 项中 43 通过、1 项因 Windows symlink 策略跳过、0 失败；该轮 25,000 条无关统一任务下定向链接 P95 为 0.53ms，提示词元数据页查询 P95 为 6.99ms。
- `node node_modules/typescript/bin/tsc --noEmit --pretty false` 通过。
- 隔离 Desktop build 通过：`../rainfall-studio-build/performance-publication-history-submission-links-r3-20261202/desktop`。
- 隐藏 Electron 合成旅程通过，Main/Core RPC P95 为 20.5/19.9ms、Core queue wait 0ms。该旅程验证 Main/preload/Core/SQLite 页面与 RPC wiring，不测这次新的上传历史 IPC，也不把隐藏窗口 frame/click 时间当可视用户体验。
- Electron 报告：`../rainfall-studio-build/performance-publication-history-submission-links-r3-20261202/electron-journey.json`。

## 未验证与后续

本轮未读取正式作品库、账号库或日志，`verified-desktop.json` 不存在；未启动/更新可视客户端或触发 GitHub Actions。`tme-ai-submission:`、外部回执、汽水工作流及跨来源历史聚合仍须读取相关来源以保持回执语义，整个历史服务尚未改成 SQL 分页。后续需要继续逐个测量这些可达来源，并核对所有来源的优先级与分页总数。

## 回退

如发现关联结果差异，恢复 `readPublicationHistory()` 原先读取全部统一发布任务并按 submission/work 过滤的路径；删除 `Repository.unifiedPublicationRowsForSubmissions()` 及 `settings_unified_publication_submission_idx` 创建语句与本交接文件。索引无业务数据，回退不需要修复或重写用户数据。
