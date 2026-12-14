# 上传历史来源定向筛选（2026-12-02）

## 原因

上传历史每 8 秒刷新。汽水音乐来源此前调用 `listWorkflowPublications()`，将全部工作流状态、dispatch 和歌曲数组反序列化到 JavaScript；Tencent AI 投稿和番茄计划来源也分别读完所有投稿/计划记录后才筛回执状态。历史增长时，这些操作会重复解析并分配大量不会出现在列表中的数据。

## 改动

- `src/core/database.ts`：增加 `submittedWorkflowQishuiJobs()`，在 SQLite 侧展开 `qishui` 数组并按 `submitted=1` 筛选，只向 JavaScript 返回已提交的歌曲对象与 runId；加入独立 Repository 查询计时和返回行数遥测。
- `src/core/database.ts`：增加 `settings_tme_ai_submission_client_idx` 部分索引和 `clientTmeSubmissionRows()`，只索引并读取 `submissionByClient=true` 的 Tencent 回执；大设置库沿用已有后台索引迁移，索引未就绪时自动走兼容筛选。
- `src/core/database.ts`：增加 `settings_plan_fanqie_history_receipt_idx` 和 `planFanqieHistoryRows()`，只索引并读取状态为 `uploaded/unknown` 的计划番茄回执；索引沿用大库后台创建策略。
- `src/core/publication-history.ts`：汽水历史改用提交项筛选；Tencent 客户端回执和番茄计划回执改用部分索引。歌名回退、歌手、账号、提示词来源、时间戳和跨来源去重语义保持原状。
- `tests/performance/publication-history-qishui-source.test.mjs`：增加 25,000 条未提交工作流历史与 40 条有效回执，对比完整前缀解析与提交项筛选的 P95，并校验结果数量/顺序。
- `tests/performance/publication-history-submission-links.test.mjs`：增加 25,000 条非客户端 Tencent 投稿与 100 条有效回执，校验部分索引查询计划、结果等价和 P95。
- `tests/performance/publication-history-fanqie-source.test.mjs`：增加 25,000 条非回执番茄计划状态与 100 条 `uploaded/unknown` 记录，校验部分索引查询计划、结果顺序和 P95。
- `tests/publication-history.test.mjs`：现有汽水历史 Core/UI 用例继续验证已提交与待提交项目隔离、B 版歌名、歌手和提示词信息。

## 影响

发布历史刷新不再在 JavaScript 中解析所有工作流状态、dispatch、未提交汽水歌曲、非客户端 Tencent 投稿或非回执番茄计划状态。Tencent 与番茄计划来源只读取匹配部分索引的记录；汽水 JSON 数组过滤仍需扫描相关 `plan-workflow-publication:` 行，因此它不是索引 seek，也不是 SQL 分页。其它历史来源和跨来源合并仍按原逻辑执行。本轮只改可读取路径，不修改数据库内容、作品、回执、账号或用户配置。

## 验证

- 25k 非客户端 Tencent 投稿 + 100 条有效回执：完整 performance suite P95 全前缀/索引为 50.28/0.12ms；聚焦读数为 37.77/0.12ms。EXPLAIN 确认使用 `settings_tme_ai_submission_client_idx`。
- 25k 未提交工作流 + 40 条有效汽水回执：完整 suite P95 全前缀/提交筛选为 135.56/59.79ms；聚焦读数为 125.45/52.33ms。结果数量和顺序一致；门禁要求候选低于 150ms 且优于基线。
- 25k 非回执番茄计划状态 + 100 条有效回执：聚焦 P95 全前缀/索引读取为 39.07/0.16ms；EXPLAIN 确认使用 `settings_plan_fanqie_history_receipt_idx`。
- `tests/publication-history.test.mjs`：4/4 通过，包括历史语义和 Headless Chromium 刷新/筛选；Tencent 索引/链接及旧库异步迁移专项 3/3，番茄历史索引专项 1/1。
- 最终完整 `tests/performance/*.test.mjs`：48 项，47 通过、0 失败、1 项因 Windows 主机禁止创建文件 symlink 跳过。
- `node node_modules/typescript/bin/tsc --noEmit --pretty false` 通过。
- `scripts/build-desktop.mjs` 隔离构建通过，输出 `../rainfall-studio-build/performance-publication-history-sources-20261202-r4`。

## 未验证与后续

未重新跑 Electron IPC journey；已有 Electron journey 不包含本次 `publish.history` 调用。未读取正式 dataRoot 或生产数据库、未打开可视客户端、未更新桌面入口、未触发 GitHub Actions。由于 SQL 仍扫描相关工作流状态，历史增长到更大规模时仍可能接近线性成本；后续若需进一步降低，应先测量该查询的 Core SQL 时间与行数，再设计可回填、可核对且与来源状态同事务维护的提交回执投影。不得为了性能丢弃未迁移的历史回执。

## 回退

若结果与既有历史不一致，将汽水分支恢复为 `listWorkflowPublications(repo)` 遍历、Tencent/番茄分支恢复原始 `settingsByPrefix()` 读取，移除三个 Repository 查询、两个部分索引 DDL 和对应性能门禁。索引不修改业务数据，无数据迁移或用户数据回滚。
