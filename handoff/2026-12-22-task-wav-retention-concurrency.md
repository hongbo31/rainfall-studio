# WAV 入库与七天清理并发下的任务接续

2026-12-22。沿用上一轮计量口径，从前一计划的终态 SQLite 事务提交，到下一计划进入真实的 Core 作词初始化。另记 Main 领取和本地替身收到请求。使用源码同级构建目录、隔离 SQLite 和真实 PCM WAV；没有打开可见客户端或使用真实账号。[上一轮接续诊断](2026-12-22-task-center-first-work-performance.md)

## 根因与改动

七天清理原先以单个请求占住 Core 串行写队列。清理逐首核对归属、写数据库、核对文件身份及删除文件。独立单跑清理时，250、1,000、2,500 首有效期外 A/B 分别占用约 2.85、11.74、34.60 秒。旧版混合对照中，每批 1,000 首清理与 WAV 同时提交，首轮调度器抢先进入 Core 作词初始化，Main 仍要等清理独占写队列的 11.82 秒和随后 WAV 入库的 1.80 秒，才能领取任务。14 次接续到 Core 初始化最大 71.1 ms，到 Main 发出替身请求最大 16,107.5 ms。旧版请求的生命周期重叠，但 WAV 和清理在队列内实际串行。[清理规模基线](../../rainfall-studio-build/wav-retention-mixed-qa-20261222/retention-scale-baseline.log) · [旧版混合结果](../../rainfall-studio-build/task-wav-retention-20261222/unfixed-both-1000-measured.log)

固定另一种队列顺序复现实际开工超时。上一计划提交终态后，在提交唤醒得到执行机会前，向 Core 的真实消息入口送达清理及 WAV 请求。旧版两条任务的下一计划分别等了 13,671.6 和 13,684.7 ms 才开始作词。首项清理占用写队列 11,792.42 ms，随后 WAV 入库 1,820.43 ms。两种到达顺序都经过相同的生产队列和处理器。[旧版开工超时对照](../../rainfall-studio-build/task-wav-retention-20261222/unfixed-both-1000-queued.log)

修改 `src/core/local-audio-retention.ts` 和 `src/core/index.ts`，把每日清理改成在原写队列中逐批运行，每批以约 25ms 为调度预算，批次之间让出执行机会。一首歌的 A/B 引用仍在同一事务中撤下，待删记录先持久化再核对并移除文件。其他写入导致归属变化时重读快照，第二个 SQLite 连接在检查中提交时重新核对待删作品。重复清理不会开启第二个扫描，切换目录、恢复、关闭等情况中止后续批次。25ms 是切片预算，单次 SQLite 写入或文件系统调用可以超过该值。未修改 3 秒门槛或任务顺序。

## 验证与回退

用于验证的 `tests/fixtures/task-io-pressure.mjs` 生成有效 WAV 与到期材料，并核查文件哈希、供应商入库回执和待对账音频。混合回归通过真实 `internal.productionFlow.importAudio` 及清理 RPC 注入压力。作词外部传输由本地替身控制。浏览器工作台与 Windows 客户端共用受测 Core。未替换安装器、桌面指针或实际工作区。

独立清理复跑 1,000 首 A/B 共 2,000 文件，总耗时约 11.84 秒，按 349 次短批归还队列，写入批次 P95 37.96 ms、最大 49.03 ms。该结果说明整个扫除仍需原有量级的时间，下一计划可以在清理完成前使用队列。[清理切片结果](../../rainfall-studio-build/wav-retention-mixed-qa-20261222/retention-scale-candidate.log)

修复后采用与旧版超时对照相同的请求到达顺序。两个任务各八个计划，库内有 10,000 条历史计划，每轮清理 1,000 首的 2,000 个到期 WAV，并真实导入一份新的 32 MiB WAV。七轮的 WAV 都在清理完成前入库，七轮均核对入库收据、磁盘 SHA-256、到期删除和保留待对账音频。接续 14/14 达标，最慢实际开工 1,460.0 ms，最慢模拟发出 1,490.4 ms。下表单位为毫秒，每格为「实际开工 / 模拟发出」。[同负载修复后日志](../../rainfall-studio-build/task-wav-retention-20261222/fixed-both-1000-queued.log)

| 计划交接 | 上一个计划状态 | 任务 A | 任务 B |
| --- | --- | ---: | ---: |
| 1 → 2 | 已完成 | 1,460.0 / 1,490.4 | 1,448.2 / 1,490.3 |
| 2 → 3 | 失败 | 1,054.8 / 1,214.5 | 1,043.6 / 1,181.4 |
| 3 → 4 | 停止 | 1,038.7 / 1,189.4 | 1,050.2 / 1,189.5 |
| 4 → 5 | 阻塞 | 1,049.0 / 1,178.4 | 1,036.5 / 1,178.3 |
| 5 → 6 | 已完成 | 1,056.0 / 1,165.3 | 1,065.8 / 1,165.4 |
| 6 → 7 | 失败 | 1,061.9 / 1,173.3 | 1,050.7 / 1,173.2 |
| 7 → 8 | 停止 | 1,033.4 / 1,154.2 | 1,044.0 / 1,154.2 |

补测每轮 64 MiB WAV 与 250 首到期作品的 500 个 A/B 文件。两项任务各八个计划，14/14 达标，最慢实际开工 1,521.5 ms、模拟发出 1,632.9 ms。七轮的 WAV 都在各轮清理结束前入库。[64 MiB 补测](../../rainfall-studio-build/task-wav-retention-20261222/fixed-both-250-64MiB.log)

最终清理专项 7/7，通过同一连接和第二个 SQLite 连接新增引用、校验期间外连接写入及工作区中止测试。Core 与生产流程 broker 61/61，旧清理和手工导入基线 25/25，无音频负载的原调度入口复跑 2/2，TypeScript 通过。[清理专项](../../rainfall-studio-build/wav-retention-mixed-qa-20261222/retention-candidate.log) · [Core 与 provider 回归](../../rainfall-studio-build/task-wav-retention-20261222/provider-broker-and-core-regression.log) · [默认调度回归](../../rainfall-studio-build/task-wav-retention-20261222/candidate-default-no-audio.log)

隔离复测入口为 `tests/performance/lyric-worker-wake.test.mjs`。三类有负载模式通过 `RAINFALL_TASK_AUDIO_PRESSURE=wav|cleanup|both` 选择。重负载用 `RAINFALL_TASK_EXPIRED_COUNT=1000` 和 `RAINFALL_TASK_WAV_MIB=32`。Windows 指向验收过的 `RAINFALL_MEDIA_TOOLS` 目录，测试只允许本地夹具目录内的实际 ffprobe 探测。CI 默认无音频负载的既有回归保留，专项运行需单独提供媒体工具。恢复原实现时，回退 Core 清理编排、清理模块及对应测试夹具。无需迁移数据，已完成的到期删除仍按原留存规则处理。
