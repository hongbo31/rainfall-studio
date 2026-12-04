# 计划材料归档与任务调度隔离（2026-12-03）

## 原因与改动

计划材料阶段原来在 Core 调度及 SQLite 事务里同步校验和复制 WAV。合成测试暂停复制后，另一计划无法推进，停止 RPC 也等不到执行。

- `src/core/plan-center-integration.ts` 将计划材料和等待封面时的预归档交给后台文件任务。每个 Core 最多同时处理两份作品，并保留 16 份待归档位置，同一作品只安排一个计划归档。空位出现即处理队首。正式材料归档优先于预归档，其他计划阶段和任务调度继续执行。
- `src/core/download-archive.ts` 复用异步流式哈希、排他复制和归档日志。文件步骤之间，SQLite 写入通过 `src/core/index.ts` 与 `src/core/studio.ts` 接回 Core 串行队列，检查归档配置、作品材料、归档记录和计划归属。最终归档与材料阶段成功在同一队列操作内确认。用户停止后，已经发出的文件操作可以结束，晚到结果不会完成已停止的计划。
- `src/core/plan-center/index.ts` 重启恢复时允许仍活跃的本地材料阶段沿用已领取的记录续跑。恢复复用原文件哈希、排他写入和归档记录。失败仍进入计划原有的失败、阻塞和手动重试流程。

## 验证

- `tests/performance/fanqie-download-worker.test.mjs` 通过真实编译 Core RPC 暂停合成 WAV 复制。优化前复现停止请求与无关计划一起等待，优化后另一个已领取材料阶段的计划跨启动续跑，并在复制暂停期间完成。第一个计划可以停止，释放复制后没有成功记录。第三个计划遇到同尺寸但内容损坏的 WAV 后进入阻塞，修复文件并重试后完成。
- 定向 Core 性能门禁 3 项通过，完整性能回归 137 项通过、1 项因 Windows 文件符号链接策略跳过。TypeScript 和 Windows 隔离 Desktop 构建通过。
- 无窗口 Windows Electron utility process 实际归档三首 A/B 双版本作品，共写六份 44 MiB WAV。同步基线观察到三份均在启动后约 1.43s 完成。初版后台归档第三项等待下一次调度，约 2.15s 完成。最终空位直接接续，两份在约 1.31s 完成，最后一份约 1.44s。各为一次同尺寸合成样本，包含第一次 Core 调度等待。
- 原始失败、候选回归与隔离构建位于 `../rainfall-studio-build/performance-governance-plan-archive`，主要日志为 `before.log`、`targeted-final.log`、`full-performance-queued.log`、`electron-plan-archive-baseline.json` 和 `electron-plan-archive-final.json`。

## 范围与回退

浏览器预览与 Windows 客户端共用 Core 调度。此次使用合成 SQLite 和文件测试，真实作品库、正式客户端、可视窗口和 GitHub Actions 待验收。其他发布事务与普通番茄归档 RPC 的写入等待仍需单独测量。

回退时还原计划材料后台调度的接线与重启恢复改动，恢复同一归档流程的同步驱动。已归档文件以及 SQLite 表结构与上版兼容。
