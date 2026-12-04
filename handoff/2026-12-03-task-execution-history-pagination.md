# 任务执行记录分页

## 起因和改动

任务中心点开「记录」时，旧接口一次回传该任务的全部执行以及每次执行的日志，界面也一次挂载全部时间线。在有 365 次执行和 10,365 个日志节点的无头 Chromium 模拟桥接对照中，打开记录并等节点就绪约 707ms。分页候选约 36ms，首屏挂载 20 次执行和所选执行的一页 100 条日志。

- `src/core/database.ts`、`src/core/publication-tasks.ts` 和 `src/core/publication-task-integration.ts` 增加执行摘要与单次时间线查询。摘要在 SQLite 分页。时间线根据任务和执行 ID 限域，将旧的内嵌日志与独立日志按时间合并，同一时间戳保持旧日志在前和原有条目顺序。查询和总数共用同一读事务。独立日志支持后台补建索引，无索引时仍可读。旧内嵌日志仍需由 SQLite 扫描所选执行的数组。
- `src/core/index.ts`、`src/shared/publication-tasks.ts` 和 `src/shared/offline-acceptance.ts` 接通共享 IPC 与 Browser HTTP，保留完整历史接口、删除任务的历史查询和七天日志保留规则。
- `src/renderer/pages/PublishCenter.tsx`、`src/renderer/components/PublicationTaskHistory.tsx`、`src/renderer/query-scheduler.ts` 和 `src/renderer/publication-tasks.css` 共用两级分页。默认打开首条执行，每次挂载一个时间线。进行中的执行可跟随最新日志页，手动查看旧日志时暂停该日志页刷新。关闭弹窗停止历史查询。保留签约选择、日志详情和 Windows 关联计划跳转。
- `scripts/performance/publication-task-history.mjs` 和两端旅程脚本增加 `--task-history`。在真实应用接口中验证历史和日志页数、翻页、切换执行、响应大小及接口调用次数。`.github/workflows/performance-regression.yml` 在两端 10 倍候选中启用。

## 验证证据

报告位于同级构建目录的 `performance-governance-task-history`。

- 在单任务 10,000 次执行与 10,000 条日志的 Core 夹具中，旧完整历史响应 9,518,891 字节，执行摘要首屏和时间线第 100 页合计 37,303 字节。两次分页读取中位数分别是 0.59ms 和 3.50ms。见 `history-core-performance.log`。
- 有 365 次历史的模拟桥接界面测量见 `legacy-renderer-history-baseline.json` 和 `paged-renderer-history.json`。使用相同数据规模进行页面节点就绪对照。
- 定向回归覆盖旧索引后台补建、旧日志合并排序、执行归属、越界、日志保留、终态无轮询、切换和关闭后的旧响应，以及页面重试。任务集成 56 项、任务界面 9 项、离线授权 4 项通过。无头窄屏验证 390×640 下键盘翻页、折叠、关闭回焦和独立滚动，另验证活动日志自动跟随尾页。见 `history-core-integration.log`、`renderer/publication-scope-ui.log`、`renderer/narrow-keyboard.log`、`renderer/active-tail.log`、`offline-green.log`。
- Browser 1 倍真实 HTTP 与 Windows 隐藏 Electron 1 倍真实 IPC 均通过。摘要首屏分别为 38.2ms、39.4ms，日志首屏分别为 38.4ms、39.7ms。两路回包均为 6,884 和 24,760 字节。见 `browser-task-history-qa-1x.json` 和 `electron-task-history-qa-1x.json`。
- Browser 10 倍门禁通过。365 次执行和最新执行的 10,001 条日志下，摘要首次就绪 46.8ms、当前执行日志首次就绪 46.9ms，翻页与切换约 26–30ms。首批为 6,885 和 24,762 字节，旧全量接口调用 0 次。见 `browser-task-history-10x.json`。
- 隐藏 Electron 10 倍绝对门禁通过。摘要首次就绪 25.7ms、当前日志首次就绪 46.7ms，翻页与切换约 13–39ms。IPC 首批为 6,885 和 24,762 字节。另与上一阶段唯一时间戳报告比较，30 项通过，发布中心首次冷读单项约 736ms，高于 705ms 的相对阈值，低于 2,000ms 的绝对预算。上一阶段报告少了本轮新增的任务日志负载，该样本需同负载复核。见 `electron-task-history-10x.json` 和 `electron-task-history-10x-comparison.json`。
- Windows 10 倍相对门禁改用同样的 365 次任务历史及 10,001 条最近日志。基线通过 `--seed-task-history` 只填充数据，候选额外验证分页。配对复核 31 项通过，发布中心首次冷读 723.1→658.9ms。候选摘要和日志首屏 34.3/55.7ms，两个任务启动和停止合计四个样本约 50–72ms。见 `electron-task-history-matched-{baseline,candidate,comparison}.json`。
- 同一候选的 Browser 10 倍门禁再次通过，摘要和日志首屏 51.6/51.8ms。后续任务状态摘要轻量化构建另通过同旅程的双端 1 倍复验。见 `browser-task-controls-final-10x.json`、`browser-task-dashboard-smoke-1x.json` 和 `electron-task-dashboard-smoke-1x.json`。
- 本地性能与查询套件 155 项通过，1 项按 Windows 符号链接环境跳过。任务顺序回归中，完成、失败、停止和阻塞均释放下一计划，入队间隔最大约 2.02 秒。该测试的终点是下一计划入队。见 `workflow-suite.log`。TypeScript、探针语法和 GitHub 工作流的 12 段 PowerShell 脚本检查通过。

## 后续和回退

在历史分页阶段的后续基线中，10,000 次同任务历史下，五次启动与停止合计解析 150,040 行，耗时中位数分别为 52.0ms 与 113.3ms。见 `dispatch-history-next.log`。随后已按活动执行和窗口限制控制读取，详见 [任务控制和定时检查限域](2026-12-03-task-control-scope.md)。

本轮使用合成库，在无头浏览器和隐藏 Electron 中验收。真实作品库、可见已安装版和 GitHub 托管门禁待验收。回退时同步撤回两端历史界面、分页接口与旅程探针。新增索引可保留，原执行和日志结构能由旧版本直接读取。
