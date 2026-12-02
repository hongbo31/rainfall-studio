# 上传历史提示词元数据按页读取（2026-12-02）

## 原因

数据看板的上传历史每 8 秒刷新一次。此前 `readPublicationHistory()` 每次都读取并解析全部 `plan-center:run:` 与 `plan-center:item:`，只为给上传记录补齐提示词引擎名称。历史计划/歌曲增长后，这两次全量读取会重复发生，即使用户只查看第一页。

## 改动

- `src/core/database.ts`：新增 `planCenterPromptTemplates(workIds, runIds)`，按当前作品/运行 ID 批量查找关联模板，作品项走现有 `settings_plan_center_item_work_idx`，run 通过设置主键关联；兼容旧库延迟索引期间的无 hint 查询。
- `src/core/publication-history.ts`：记录中间态提示词来源引用。先按原有字段过滤、去重、排序和分页；无提示词筛选时仅解析当前页最多 50 行的模板信息。用户按提示词引擎搜索时，仍批量解析全部其它筛选候选，保证总数和筛选语义不变。目录上传已有的显式 prompt metadata 和下载归档回退保持优先级/兼容。
- `tests/performance/publication-history-prompt-scope.test.mjs`：增加 25,000 组无关 run/item 合成数据，禁止宽范围 Plan Center 前缀读取，验证默认页最多解析 50 个作品/run，提示词搜索检查全部候选、结果正确，并校验索引和 50ms 页面查询预算。
- `tests/publication-history.test.mjs`：修正 CSV 指标报表测试。该模块已按用户此前要求移除；旧 UI 测试仍尝试点击已删除的 summary，导致无关超时。现在验证报表和导入按钮不存在，并继续覆盖上传记录刷新与筛选。

## 影响

当前页默认读取不再随无关 Plan Center run/item 历史线性增加；提示词筛选保持精确全量语义。其它上传来源的枚举、跨来源回执去重及精确总数仍按当前设计读取所有相关发布记录；本次不宣称整个历史服务已改成 SQL 分页。

## 验证

- 专项合成测试：25,000 组无关 run/item 下默认页最新 P95 6.65ms，最多批量查当前 50 条。
- 全性能/Core/Renderer/snapshot 回归：90 项中 89 通过、0 失败、1 项因 Windows 主机策略禁止创建文件 symlink 而跳过。
- `tests/publication-history.test.mjs`：3/3 通过，含 headless Chromium 页面刷新与组合筛选。
- `node node_modules/typescript/bin/tsc --noEmit --pretty false` 通过。
- 隔离 Desktop build 通过；最新 hidden Electron Main/Core IPC journey 通过，RPC P95 22.8/21.9ms、Core queue wait P95 0ms。隐藏窗口 frame/click 数值不代表可视交互耗时。
- 最新报告和 build：`../rainfall-studio-build/performance-publication-history-prompt-scope-r2-20261202/`。

## 未验证与后续

没有读取正式作品库或账号数据，没有启动/更新可见桌面客户端，也没有触发 GitHub Actions。需要继续处理上传历史来源本身随发布记录增长的全量枚举/聚合；设计需先明确跨来源去重键与官方回执、用户记录的时间/状态优先规则，再建立一致性可回填的投影或真正按页查询。GitHub Electron baseline workflow 的实际 CI 运行也仍待验证。

## 回退

如发现提示词引擎搜索或历史来源兼容问题，可恢复 `readPublicationHistory()` 原有全量 run/item map 构建和 eager prompt resolution，删除 `Repository.planCenterPromptTemplates()` 及专项性能测试。此改动不修改已存作品、回执或用户配置，无需数据迁移或数据回滚。
