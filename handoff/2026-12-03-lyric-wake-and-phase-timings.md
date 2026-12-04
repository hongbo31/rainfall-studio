# AI 作词就绪通知和分段耗时

作词任务写入后，原路径等 Main 每 2 秒查询一次。完成生成后的评分和返工也经过同一个轮询。两条请求都在执行时，旧领取逻辑还会忽略到达的并行补位信号。

- `src/core/lyric-writing.ts` 持久化本次阶段的就绪时间。写入就绪任务后通知 Studio，Studio 合并当前批次，在 SQLite 外层事务返回后按该任务主键复核。回滚、已停止及已切换的库不会产生领取信号。
- `src/core/studio.ts`、`src/core/index.ts` 与 `src/main/bootstrap.ts` 将就绪信号从当前 Core 进程传给 Main。信号只含事件名称。Main 仍通过原列表和领取接口读已提交的数据，保留 2 秒兜底、离线隔离和工作区代际校验。
- `src/main/provider-text.ts` 在满槽或读取队列时合并本次唤醒，释放后补读一次。旧任务的发送前校验、停止、并发上限及用量记录走同一条路径。
- `src/core/workflow/provider-text.ts` 使用现有运输层发出回调，`src/main/performance-telemetry.ts` 只接受固定阶段标签和随机诊断 ID。产生 `generate`、`score`、`rewrite` 等各自的排队、领取、写入请求及响应耗时。支持区分发送前结束和发出后无回执，旧记录缺少就绪时间时不填排队时长。记录位于当前数据根的 `diagnostics/performance-YYYY-MM-DD.jsonl`，沿用七天保留。

## 验证与范围

- `tests/performance/lyric-worker-wake.test.mjs` 在隔离真实 Core IPC 上先复现旧版 1 秒内没有通知。修复后作词创建到通知约 9.7ms，到测试消费者领取完成约 14.3ms。通过实际任务接口启动两个顺序计划，第一计划从启动任务到领取约 0.96 秒，在隔离库落下完成状态到后续领取约 2.01 秒。测试使用真实 Core 定时器和一个测试消费者，未调用供应商。覆盖回滚、已停止、同批合并和重复启动。证据位于同级构建目录 `performance-governance-lyric-wake/lyric-worker-wake-{red,green}.log`。
- `tests/lyric-writing.test.mjs` 使用模拟传输验证两条请求占满时的补位，第二条仍等待的情况下，第一条可以随着通知进入评分。诊断测试检查写入 JSONL 的阶段、长排队值、脱敏字段及拒绝未知标签。性能工作流包含定向用例。
- 合并选择 10 项全部通过，模拟满槽后约 1.0ms 补位。若初次收到通知时已知列表有未领取的作词，释放位置后可直接补入。旧版此场景等待 500ms 仍未再发出，见 `performance-governance-lyric-wake/lyric-backlog-red.log` 及 `final-lyric-notification-gate.log`。阶段字段和对照结果见 [作词阶段诊断](2026-12-03-lyric-provider-phase-telemetry.md)。
- 作词全组选跑 40 项，31 项通过，9 项失败。失败名称与上一轮旧 broker 全组对照一致，集中在音乐创建、纯音乐单阶段和既有评分断言。见 `performance-governance-lyric-wake/lyric-writing-full-final.log`。

实际供应商延迟和正常账户环境下的计划结束到下一首首次发出均待测。阶段诊断依赖新版之后的新样本，旧记录只能量到整个作词节点。回退时同步恢复 Studio 与 Main 通知、broker 及相应诊断，旧版本可继续轮询和读取作词任务。
