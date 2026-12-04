# 作词重试和关联计划选择刷新

计划中心的继续作词确认成功后，刷新范围只包含列表和历史。当前已经打开单次执行时，历史读取被禁用，所以原执行状态只能等下一次轮询。`src/renderer/pages/PlanCenter.tsx` 复用已有定向刷新，立即请求当前页及原执行详情。取消仍只关闭确认框。「立刻执行」沿用现行入口，尝试新建，遇到未决回执后打开原执行核对。

任务中心的关联计划选择器有独立的数据页。另一窗口修改艺人后，切回时旧搜索结果和已选计划的缓存不会自动更新。`src/renderer/components/PublicationPlanPicker.tsx` 在窗口重新可见或获焦时刷新当前页及已选 ID，保留搜索词、页码、选择和顺序。连续可见和聚焦事件合并处理。页面持续可见时仅按原查询及翻页规则读取。

`tests/plan-workflow-ui.test.mjs` 用无头 Chromium 固定页面可见性验证两处变更。关闭轮询时，继续作词确认成功后各发一次计划列表和原执行详情请求，取消时无额外请求。返回选择器时只发当前 50 条分页查询及已选 ID 查询，旧艺人搜索词失去匹配，右侧保留原选择并显示新艺人。旧测试跟随现行重评分、最高分采用、未决回执核对和番茄 200 首上限接口。完整工作流测试 9 项通过，查询调度与快照 16 项通过，TypeScript 通过。`.github/workflows/performance-regression.yml` 将原有编辑器定向检查扩大到完整工作流界面。

扩展测试发现模式切换时的断言可能先匹配旧任务表格，再读取新实例尚未加载的按钮。`tests/fixtures/publication-scope-ui.tsx` 和 `tests/publication-scope-ui.test.mjs` 将任务行、按钮和执行记录限定到同一模式实例，并实际打开新建表单、取消后查看历史。该套件最终通过 12 项，原始证据在同级 `performance-governance-plan-material-confirmation` 的 `scope-ui-history-focused.log` 和 `scope-ui-current-mount-full.log`。

原始日志位于同级构建目录 `performance-governance-plan-run-detail`，文件为 `plan-workflow-ui-retry-refresh-red.log`、`plan-workflow-ui-picker-focus-red.log`、`plan-workflow-ui-picker-focus-green.log` 和 `plan-workflow-ui-picker-query-suite.log`。确认与选择器验证使用合成无头浏览器，正式库和可视安装版未验收。回退可恢复两处刷新调用和相应门禁，不涉及 SQLite 结构及草稿内容。
