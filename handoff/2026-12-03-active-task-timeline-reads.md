# 活动任务时间线增量读取

运行中的任务每次调度都会重新构造已关联计划的时间线，包括已完成的前序计划。Core 根据活动指纹避免重复写入，但仍读取并构造不变的日志。浏览器活动按动态 JSON 路径过滤，存在大量无关活动时，SQLite 还要遍历活动前缀。

`src/core/database.ts` 为浏览器活动增加可后台补建的 runId 部分索引，在当前 SQLite 连接的临时表记录已读取的关联计划。当计划执行、歌曲、阶段、发布或浏览器活动行改变时，事务内撤销对应的读取确认。其他连接提交后用 SQLite `data_version` 发现变化。更新使用行变更，兼容旧记录及同一时间戳写入。

`src/core/publication-tasks.ts` 和 `src/core/publication-task-integration.ts` 每轮仍核对调度所需状态，仅为变化的关联计划生成时间线。保存日志、去重游标和确认共用事务。重新打开时基于原游标消除重复。停止和终态会释放临时确认，其他连接或旧代码结束的任务在下一轮回收。原先的七天日志策略持续生效。

## 验证

`tests/publication-tasks.test.mjs` 在首个计划完成、第二个等待和 10,000 条无关浏览器活动的合成库中，5 次空闲 tick 的时间线查询由 30 次降为 0，耗时中位约 9.24→0.60ms。用例验证了同时间戳晚到的苏诺接收、阶段结果与番茄发布、中途回滚、其他连接提交、旧索引后台补建、终态回收与日志到期。见同级构建目录 `performance-governance-active-timeline/tick-timeline-final-targeted.log`。

内存库同样索引下，只改变临时触发器，七组各写入 5,000 条日志的中位数从 48.07ms 到 68.31ms，每条约多 4 微秒。浏览器活动查询命中 runId 索引。见 `performance-governance-active-timeline/timeline-trigger-cost.log`。

Core、任务调度、兼容性和性能相关合并回归 123 项通过，`tsc --noEmit` 通过。见 `performance-governance-active-timeline/timeline-full-core.log`。

合并构建通过隐藏 Windows Electron 及 Browser HTTP 10 倍合成门禁，与上一轮同负载 **31 项对照全部通过**。Windows Core tick P95 两版均为 4.8ms。Browser 执行摘要与日志首屏分别 43.3/43.5ms，旧接口调用为零。见 `performance-governance-lyric-wake/electron-10x-{baseline,candidate,comparison}.json` 和 `browser-10x-candidate.json`。

本地运行性能工作流的 Core、Renderer 和性能套件，159 项通过，一项 Windows 符号链接环境跳过。见 `performance-governance-lyric-wake/performance-workflow-suite.log`。发布的桌面数据指针当前不可用，验收范围为隔离库。

存在其他 SQLite 写入进程时，当前活跃任务可能在下一轮补读活动，并从保存的游标继续。有变化时仍会重建该次计划执行的相关活动。真实作品库、正式安装版和托管工作流仍待验收。回退恢复原调度读取，已有日志、游标和索引可保留。
