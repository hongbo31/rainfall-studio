# 工作流计划发布后台准备（2026-12-03）

## 原因与改动

带发布节点的工作流在材料阶段完成后，Core 调度器会在 SQLite 事务内同步读取 WAV 和封面、归档以及登记平台任务。暂停 WAV 哈希的隔离 Core 测试中，旧版本的停止请求和页面查询等待超过 3 秒。

- `src/core/plan-center-integration.ts`、`src/core/plan-workflow-publication.ts` 将番茄音乐、汽水音乐和腾讯音乐工作流的本地发布准备移到后台。每个 Core 同时最多准备两个计划，同一执行只准备一次。准备耗时以 `planCenter.publicationPreparation` 单独记录。
- `src/core/publication-queue.ts`、`src/core/fanqie-work.ts`、`src/core/simple-publication.ts` 复用原录音和封面选择、文件哈希与发布校验。多平台共用同批归档，完成前核对计划、账号、文件与作品版本。番茄任务、腾讯任务、汽水待处理项和工作流发布状态在同一事务提交。停止、并发发现已有任务及核验期间改动材料都重新检查。
- `src/core/database.ts`、`src/core/plan-fanqie.ts` 增加按作品与批次检索。进度观察按任务 ID 读取，番茄合同校验额外读取同批成员。发布确认、线上回执、签约和批次顺序沿用已有规则。
- `tests/performance/fanqie-download-worker.test.mjs` 暂停音频文件读取，确认可停止计划、加载两页并启动另一个计划。另一个计划使用独立音频，在暂停期间完成。解除暂停后，未停止的混合工作流一次登记三个平台的本地工作。
- `tests/core-performance.test.mjs` 验证 20,000 条无关任务下的索引命中、无全量历史读取，以及同批未完成时继续等待合同。

## 对照测量

Windows 无窗口 Electron utility process 使用一首含 44 MiB WAV 的合成番茄工作流，期间持续轮询三个 Core RPC。每侧启动五次，表中取每次请求峰值的中位数；入队时间从 Core 就绪后的探针预热计起，包含约 1 秒调度等待。

| 指标 | 原实现 | 修改后 |
| --- | ---: | ---: |
| 串行 Core 请求 | 134.44ms | 9.80ms |
| 计划中心查询 | 136.99ms | 11.99ms |
| 任务中心查询 | 137.11ms | 12.15ms |
| 工作流入队 | 1128.98ms | 1128.61ms |

另一次 20,000 条无关任务对照中，十次发布进度观察的完整历史读取由 20 次降到 0 次，平均由 15.65ms 降到 0.26ms。

报告位于 `../rainfall-studio-build/performance-governance-workflow-publication`。完整性能回归 142 通过、1 项受 Windows 文件符号链接策略限制跳过，独立计划在 WAV 校验暂停期间从启动到完成用时 999ms。本地发布和专辑集成分别 19/19、14/14。扩展工作流套件 43 通过、22 失败，同一份测试在改动前的隔离副本复现同样 22 项失败。TypeScript 检查和隔离 Desktop 构建通过。

## 验证边界与回退

浏览器预览与 Windows 客户端共用此次验证的 Core。真实作品库、可视窗口、已安装客户端和 GitHub Actions 待验收。当前 Windows 用户目录未找到已验收桌面指针，本轮使用独立数据库和合成文件。

旧版专辑发布以及旧版番茄计划的本地例行同步还有同步材料校验。现有材料持久格式兼容。若要回退后台准备，可从 `tickPlanCenter` 移除传给 `syncWorkflowPublications` 的检查点参数，恢复其同步入口。新增索引可以保留。
