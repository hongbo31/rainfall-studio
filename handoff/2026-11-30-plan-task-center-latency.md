# 计划中心与任务中心响应优化（2026-11-30）

## 本轮目标

定位并降低计划中心、任务中心页面加载和操作等待；让任务手动启动后尽快创建首个关联计划；让后续诊断能区分前台请求排队、Core tick 和具体 tick 阶段耗时。

## 现场证据

- 用户授权读取本地数据库和数据目录。本轮只读检查的实例为 `http://127.0.0.1:60100/`，通过运行进程确认数据根 `E:\WYX\wyx\rainfall-studio-browser-dev\data`，SQLite 为 `production\library.sqlite`；没有写库、删除或移动数据、重跑任务、操作可见 UI 或重启现有进程。
- Plan Center 现场快照约有 26 个计划、369 个 run、918 个 item、1,293 个阶段；Publication Task 有 3 个定义、89 个 run。中心表的定向 SQLite 查询中位耗时为约 0.01–2.60ms，显示 SQL 本身不足以解释用户观察到的数秒等待。
- 现场共有 106 个 stopped run（其中 90 个带 `stopRequested`）和 67 个 blocked run；原 `tickPlanCenter` 每秒从完整列表中遍历非 completed/failed 的历史记录。旧 stopped/blocked run 会增加解析和筛选负担。
- Core 使用单一队列串行运行 IPC 和每秒 tick；慢 tick 运行时前台请求不能抢占它。计划任务时间线显示手动启动后约 2.35 秒创建首个子 run、再约 1 秒进入执行阶段；计划间隔为约 0.1 秒，低于 3 秒目标。外部作词、音乐生成和素材核验阶段单次耗时为数分钟，和 UI 响应/调度延迟是不同问题。
- 本结论适用于本轮读取的实例和时点。不能据此断言任意后续任务的网络、AI 服务或浏览器自动化耗时。

## 修改

- `src/core/request-queue.ts`：保留 Core 单线程/串行访问；同一时刻只留一个待执行 tick。已标记的 IPC 前台请求优先于普通排队 tick；tick 等待满 1 秒或已处理 8 个请求时获得执行机会，避免 tick 被持续请求永久饿死。记录各请求的排队等待与执行耗时。
- `src/core/index.ts`、`src/core/studio.ts`：标记 IPC/tick 队列项；为大于 250ms 的队列等待/执行和大于 100ms 的 tick 阶段写入脱敏日志与最近 100 条内存诊断。tick 错误不再静默丢弃，记录安全错误码。诊断标签不含歌名、歌词、账号凭据或请求正文。
- `src/core/plan-center-integration.ts`：tick 不再调度终态 run；只有确有未完成阶段/发布/专辑工作的 blocked run 才保留；按 run 建立 item 索引，减少历史 run 扫描。活动 Dot 流程保留原秒级同步，空闲的 Dot 请求/配置检查限为 3 秒一次。
- `src/core/publication-tasks.ts`：手动开始任务时在同一 Core 操作内立即 `advance` 首个计划，之后的计划继续按现有顺序等待当前计划返回结果。
- `src/renderer/use-center-query.ts`：限制每个中心查询 hook 同时最多 2 个底层读取，只保留一个待执行刷新；超时显示可重试错误并保留上次数据，隐藏页面停止自动轮询。尚未返回的底层 IPC 不会被假装取消或并发叠加。

## 影响与兼容性

- Core 仍串行访问数据库，不引入读写竞态。连续前台 IPC 时 tick 最迟在 1 秒等待阈值或 8 个请求后让行；当前已经运行的长 tick/IPC 不能中途抢占。
- 第一个关联计划会在任务开始调用里创建；其后阶段启动仍取决于路由校验、provider 状态和外部服务响应。后续计划仍等上一个计划产生返回状态后按序推进。
- 各中心查询单独做并发上限，不改变返回数据格式；超时不代表底层操作取消。
- 空闲 Dot 回执/桥接状态刷新允许最多 3 秒的检测延迟；活动 Dot run 仍维持原同步节奏。
- 诊断目前是内存环形记录及 Core 日志输出，不回填旧日志，也不保证跨进程重启保留。现运行的客户端仍是旧进程，需下次正常启动新版源码后才能验证这些诊断。

## 涉及文件

- `src/core/request-queue.ts`
- `src/core/index.ts`
- `src/core/studio.ts`
- `src/core/plan-center-integration.ts`
- `src/core/publication-tasks.ts`
- `src/renderer/use-center-query.ts`
- `handoff/PROJECT-HANDOFF.md`
- `docs/project/board.md`

这些源码文件还包含本轮之前的未提交工作；本交接只归属以上与性能/调度相关的局部改动，不应回退或覆盖其他功能改动。

## 验证与未验证事项

- 只读 SQLite 查询与中心表数据规模核对完成；没有修改数据库。
- 静态查看了 IPC 队列、tick 遍历、查询 hook 和任务开始路径。
- 按开发约定，本轮没有运行测试或构建；没有重启 60100 浏览器实例、未做可见 UI 验收，也没有声称改后达到 3 秒目标。
- 需要在新版下一次启动后验证：任务中心立即执行至首个子 run 创建/阶段开始的时长；连续 8 个关联计划返回后的派发间隔；计划中心首屏和按钮操作延迟；Core 慢请求及 tick 阶段诊断。

## 回退方法

如遇兼容问题，逐项回退本轮在队列优先级/tick 合并、Plan Center tick 过滤、任务启动即时 `advance`、中心查询并发/超时上的局部改动，并移除 Core 性能采样调用。只撤销本轮对应 diff；不得恢复/覆盖同一文件中先前用户或其他任务留下的修改。数据库未迁移、未改写，无数据库回退步骤。
