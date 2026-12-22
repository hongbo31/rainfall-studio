# 任务计划调度和作词开工计时

2026-12-22。任务中心已有“等待中”和进度时间线。新增共享 Core 与 Main 性能记录，定位下一计划未开工、作词任务等待领取、请求已发出和等待回执各段耗时。调度策略、计划数据格式和外部提交条件均沿用原实现。浏览器工作台与 Windows 客户端使用同一条性能收集链，记录落在工作区数据根的 `diagnostics/performance-YYYY-MM-DD.jsonl`，随现有七天规则清理。

| 事件 | 语义与关联字段 |
| --- | --- |
| `task.plan-terminal-observed` | 调度器在成功接续前观察到上一个关联计划的终态。`at` 是观察时间，`durationMs` 是观察至下一计划关联提交的单调时钟耗时。`traceId` 是上一个计划运行 ID，`operationId` 是任务运行 ID。仅在成功提交下一关联时发出；末项、跳过、有占用时的重复观察由原任务时间线覆盖。精确的前项数据库提交需要另以隔离夹具量测。 |
| `task.plan-linked` | 子计划和任务关联记录事务已经返回。`traceId` 是新计划运行 ID，`operationId` 是任务运行 ID。 |
| `lyric.local-start` | 普通 AI 作词进入实际作词业务初始化。豆包、天音分别有自己的开工事件。`traceId` 是计划运行 ID。 |
| `lyric.job-linked` | 普通作词任务已写入并关联至计划阶段。通过 `traceId` 查计划运行，`operationId` 是作词任务 ID。天音依赖的上游作词任务也有此关联。 |
| `lyric-provider-phase` | Main 记录领取前排队、领取耗时和 API 传输、回复等阶段。新增 `lyricJobId` 对应 Core `lyric.job-linked` 的 `operationId`。原 RPC 跟踪和供应商操作 ID 仍可使用。 |

记录采用固定事件名称及校验过的 UUID，不包含歌词、凭据、账号名称、路径或请求体。应用程序遇到诊断错误仍继续业务。关联到其他独立执行、没有发起作词的其他首步、未实际提交后继关联的阻塞，原时间线仍是核查来源。

修改 `src/core/publication-tasks.ts`、`src/core/publication-task-integration.ts`、`src/core/studio.ts`、`src/core/plan-lyric-performance.ts`、三个作词实际入口、`src/main/provider-text.ts` 和 `src/main/performance-telemetry.ts`。TypeScript 通过，性能收集器专项 12 通过、1 因 Windows 符号链接权限跳过。应用核心大套件 `plan-workflow-refactor.test.mjs` 有 105 通过、32 失败，同一工作区源码及测试仅回退本次诊断涉及八个既有文件的隔离基线也有同名 32 项失败。未涉及正式库、桌面指针、生产账号、可见窗口或发布。真实计划接续时延由独立性能探针记录。

回退时移除事件生产和收集器新增允许项及对应测试即可。旧日志仍按原七天规则自然清理，不需要修改数据库，也无需删除诊断目录。
