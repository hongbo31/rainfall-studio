# 任务中心服务端分页读取（2026-12-02）

## 原因

任务中心每 4 秒轮询时，旧路径把全部任务定义和计划选项传到 Renderer，再由页面本地搜索、过滤和分页。任务数量增长会持续增加 Core JSON 解析、IPC 载荷、Renderer 处理与内存占用。上一轮已把展开详情拆为 `publicationTasks.progress`，但列表轮询本身仍是全量读取。

## 改动

- 新增 `publicationTasks.page`，支持任务名/关联计划名搜索、状态过滤和 1-based 分页，默认每页 50、最大 100；旧 `publicationTasks.list` 保留兼容。
- Repository 在 SQL 侧完成标题匹配、计数和分页；无状态过滤时只解析当前页。状态取决于实时 Plan Center 状态，因此状态筛选仍需按候选任务计算状态后分页。
- 新增 `settings_publication_task_definition_active_idx` partial expression index，只覆盖任务定义、按软删除位过滤并利用隐含 rowid 顺序返回页；EXPLAIN 回归确认查询使用该索引且不建临时排序表。旧库超过 2,000 行时走已有后台索引迁移机制，索引构建期间自动移除 hint 并回退到兼容查询；完整迁移后新写入由 SQLite 维护索引。
- 新响应只携带当前页任务引用的计划摘要。`publicationTasks.plans` 在用户打开任务编辑器时才读取完整计划选项，避免把编辑器数据并入定时轮询。
- 增加批量精确读取计划设置的方法；通用 `settingsByIds()` 使用主键查询，不强制仅覆盖 plan 定义的 partial index；Renderer 把搜索 debounce 设为 250ms，并由 Core 返回总数、页码和页大小。
- 新读方法加入并发只读 IPC 分类与离线验收白名单；UI/性能夹具改用分页契约。

## 涉及文件

`src/shared/publication-tasks.ts`、`src/core/database.ts`、`src/core/plan-center/storage.ts`、`src/core/publication-tasks.ts`、`src/core/publication-task-integration.ts`、`src/core/index.ts`、`src/shared/offline-acceptance.ts`、`src/renderer/query-scheduler.ts`、`src/renderer/pages/PublishCenter.tsx`、`src/renderer/components/PublicationTaskEditor.tsx`、相关任务中心/离线验收/性能 journey 测试与脚本。

## 验证

- 10,000 个合成任务的分页回归通过：返回 50 行、关联计划名可搜索、没有调用全量任务前缀 API，分页 JSON 小于全量定义 JSON 的 1/20；EXPLAIN 证明使用 partial index、没有临时排序，Core page P95 1.05ms，低于 50ms 绝对预算。definitions-only 前缀读 P95 23.13ms 仅作诊断；由于两条路径工作量不同，门禁不要求前者必须快于后者。
- `publication task page IPC` 定向集成 1/1 通过；离线验收 3/3、Renderer query scheduler 9/9 通过。
- 与 Windows workflow 相同的性能/Core/Renderer/snapshot 门禁命令通过：82 项中 81 项通过，1 项文件 symlink 检查因当前主机策略不允许创建 symlink 而跳过，失败 0 项。
- 大旧库索引续建定向测试通过：3,000 条既有任务记录时首页读取可在索引未完成阶段正确回退；后台索引最终可用，之后新增定义能立即反映在分页总数中。
- Chromium 1,000 任务/计划 journey 通过；任务中心就绪 P95 355ms。搜索 P95 284.9ms，其中包含 250ms debounce。展开任务只调用 `publicationTasks.progress`，无 dashboard 重读。
- 隔离隐藏 Electron 使用 1,000 个合成任务及临时数据根；`publicationTasks.page` Main/Core P95 11/10.6ms，队列等待 P95 0ms。隐藏窗体 click/frame 被 Chromium 节流，不代表可视 UX。
- 隔离 Desktop build、Browser 和 Electron journey 报告位于 `../rainfall-studio-build/performance-task-dashboard-page-20261202/`。
- 性能回归 workflow 原先装 Node 22，而启动脚本及性能指南要求 Node 24；已统一到 Node 24，避免正式 CI 和本机/运行时使用不同主版本。当前没有触发 GitHub Actions 实跑。

## 影响与边界

索引是可重建的 SQLite 对象，不改用户作品、计划、任务或配置；旧 list IPC 仍在以兼容旧调用方。分页默认顺序保持 settings rowid。状态过滤仍需核算候选任务的动态状态；标题搜索也需要扫描符合范围的任务标题/关联计划，极大数量下尚未压测。主库索引在超过 2,000 行时异步创建，迁移前走旧查询。Plan Center dashboard 端到端验证发现，关联摘要的通用 ID 查询不能强制使用仅包含计划定义的 partial index；该回归已在 `2026-12-02-plan-center-paginated-dashboard.md` 中修复和记录。生产库与实际用户数据规模未测。

未验证：没有有效 `verified-desktop.json`，未读真实 dataRoot/作品库，未打开可视 Electron 或 Browser，未更新桌面入口，未触发 GitHub Actions。全仓类型检查仍有 `src/main/plan-pule.ts` 的 3 条 `creationMode` 诊断。刚复跑完整 `publication-tasks.test.mjs` 为 38/49；11 项失败集中在任务启动/停止、重试及阶段状态断言，分页、状态过滤、分页 IPC 与展开进度测试通过。失败项尚未与干净基线对照，不能归因于本轮分页改动。另有 plan-workflow/platform-management UI 宽范围用例失败，同样未做 clean-base 对照。

## 回退

仅回退本轮 `publicationTasks.page`/`publicationTasks.plans` 契约、`settings_publication_task_definition_active_idx` 创建语句、Repository/Core/IPC 路由、Renderer 分页调用及相应夹具，恢复任务中心读取旧 `publicationTasks.list`；保留此前独立的 `publicationTasks.progress` 展开详情改动。索引删除仅涉及可重建 SQLite 查询结构，不回滚用户数据。不要用整仓 reset/revert 覆盖其他工作区改动。
