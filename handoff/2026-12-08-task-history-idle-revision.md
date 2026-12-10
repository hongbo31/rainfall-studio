# 活动任务历史与时间线空闲读取（2026-12-08）

## 原因与改动

任务中心的活动执行记录和展开时间线各每 4 秒读取一次 `publicationTasks.historyPage` / `timelinePage`。两项只读查询只返回 SQLite 中的任务运行和日志记录；没有变化时重复传输、解析与渲染同一页。`src/renderer/components/PublicationTaskHistory.tsx` 给两项查询使用现有 `snapshot.revision` 探针，修订未变时跳过整页读取。修订增加、手动刷新、重新可见或探针失败仍完整读取；分页选择和历史记录格式不变。

新增 `tests/publication-task-history-idle-ui.test.mjs`，在真实组件中用时钟核对两个活动查询的空闲跳读与修订变化后补读/新日志显示。Windows 性能工作流的任务 UI 步骤纳入此用例。浏览器和 Windows 客户端共用 Renderer；Core 数据和用户资料库未修改。

## 验证

- 新增真实组件 1/1 与计划历史组件 1/1 通过，TypeScript 无报错，隔离 Desktop Main/Core/Renderer 构建通过。
- 十倍合成库 Browser HTTP 任务历史旅程通过：365 次执行和最新 10,001 条日志下，首历史页 45.8ms、首时间线 67.4ms；隐藏 Electron 分别 56.2/57.0ms，均无超预算或无界读取。报告在 `../rainfall-studio-build/performance-task-history-revision-20261208/`。两端旅程验证操作读数，空闲跳读由组件用例验证。
- 新版托管 CI、正式库和可见客户端未验；当前用户已验收桌面指针缺失，未触碰正式库或桌面入口。

## 后续与回退

托管工作流运行后核对该 UI 用例与 10 倍双端报告。若任务时间线引入不经 Core SQLite 写入的来源，移除这两项查询的 `revisionProbe` 即恢复原 4 秒完整读取；无需迁移数据。
