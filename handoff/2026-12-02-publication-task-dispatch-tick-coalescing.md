# 任务中心计划派发 tick 连续性（2026-12-02）

## 原因

Core 每秒触发一次调度 tick。旧队列会把正在运行时到达的 tick 调用直接合并到当前 Promise；如果当前 tick 跨过了一个计时周期，执行结束后没有补一轮推进，任务中心可能还要等待下一个整秒周期才启动后续计划。

## 改动

- `src/core/request-queue.ts`：运行中的 tick 期间，后续定时信号合并为至多一个待执行 tick；重复信号共享该待执行 Promise。正常的交互请求优先级及每轮 tick 后最多处理 8 个常规请求的公平性保持不变。
- `src/core/index.ts`：使用共享的 `coreTickIntervalMs=1000` 常量，供生产定时器和性能夹具共用。
- `tests/core-performance.test.mjs`：验证队列中重复 tick 合并、运行期间的补偿 tick 合并，以及交互请求可先于补偿 tick 执行。
- `tests/performance/publication-task-dispatch-latency.test.mjs`：用真实 Core 队列、1 秒调度周期和合成计划，测量首计划派发和子计划状态持久化到下一计划创建的间隔；硬门槛为 3 秒。

## 验证

- 性能/Core/Renderer 调度套件合计 84 项：83 通过、0 失败、1 项因 Windows 主机策略禁止创建文件 symlink 而跳过。
- 合成四计划旅程：首计划创建 2.6ms；后续派发 P95/最大值 1,008.7ms，低于 3,000ms 目标。样本属于本地队列与 SQLite 合成旅程，不包含 AI、官网或外部服务耗时。
- `node scripts/build-desktop.mjs` 隔离 Desktop bundler build 通过，最终输出 `../rainfall-studio-build/performance-plan-publication-read-20261202/desktop`，包含本轮 queue 修改；未启动应用。
- `node node_modules/typescript/bin/tsc --noEmit` 未通过：仅报告 `src/main/plan-pule.ts` 的 3 条类型诊断（`creationMode` 可选性/缺失）；本轮未修改该文件。

## 影响与限制

只改变 Core 内部定时 tick 的合并方式，不重复任何平台写操作，也不改任务/计划状态语义。tick 若被其他本地 Core 工作长时间占用，补偿 tick 会在当前工作结束后按既有队列公平规则执行；该队列无法抢占已运行的同步本地工作。用户可见桌面、GitHub Actions 与正式 dataRoot 尚未验收。

## 回退

恢复 `request-queue.ts` 中 `runningTick` 合并分支与原始 `queue.tick()` 行为，移除 `coreTickIntervalMs` 并将 Core 定时器恢复为 1000ms，删除两项回归测试。任务记录和业务数据不需迁移或清理。

## 2026-12-02 终态结果派发回归续轮

原因：原性能旅程的五个相邻计划仅模拟上一个计划 `completed`，未覆盖用户要求的失败、停止和阻塞都要放行后续计划。

改动文件：`tests/performance/publication-task-dispatch-latency.test.mjs`。把合成序列扩展为 `completed → failed → stopped → blocked → completed`，断言每种终态之后下一计划都被创建，并继续测量从上一状态持久化到下一创建的间隔。生产逻辑未改。

验证：定向 Node 性能旅程通过。首计划创建 1.4ms；完成/失败/停止/阻塞四种终态交接均发生，最大交接 2,026.3ms，低于 3,000ms 硬门槛；整项约 7.1 秒。随后完整 `tests/performance/*.test.mjs` 53 项中 52 通过、1 项因 Windows 主机策略禁止创建文件 symlink 而跳过、0 失败；复测派发旅程最大交接 2,022.6ms。结果来自真实 Core request queue 与内存 SQLite 合成旅程，不包含远端 AI、浏览器或官网等待。

影响与未验证事项：仅提高 CI/本地性能回归测试对终态连续性的覆盖，不改变调度实现。GitHub Actions 尚未实际运行；本地同步 Core 工作仍不可抢占，真实 dataRoot 和可视客户端未验收。

回退：恢复本文件上一个“四计划、仅 completed”版本的 `tests/performance/publication-task-dispatch-latency.test.mjs` 断言和 fixture；无数据迁移或清理。
