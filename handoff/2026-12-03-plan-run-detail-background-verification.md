# 单次计划执行详情的后台素材校验

## 原因和改动

计划中心打开单次执行时，材料预览及歌词对齐分别同步校验同一份音频。若多首歌引用同一原录音，Core 会再为每首处理一遍。详情请求还与计划停止、定时调度共用串行入口。

- `src/core/plan-center-reads.ts`、`src/core/plan-center-integration.ts`、`src/core/studio.ts` 将正常 `planCenter.runDetail` RPC 接到现有的后台文件校验逻辑。一次稳定请求内，同一资产的摘要只校验一次。返回前重验文件身份。若文件替换或素材持续变化，最多重试一次，每次至多四轮文件收集。检测到损坏时继续显示缺失或损坏提示，歌词对齐状态同时失效。
- `src/core/index.ts` 将执行详情放入独立的有界读取队列，只有短暂的元数据读取和服务初始化经过 Core 写入队列。托管音乐复用同一个生产流程服务，备份恢复替换数据库时旧详情请求返回 `WORKSPACE_CHANGED`。耗时的 WAV 和封面哈希退出写入队列，日志增加 `planCenter.runDetail.fileVerification`。
- `scripts/performance/plan-center-history.mjs` 使用已登记到合成作品库的 44 MiB WAV，增加从计划历史打开单次结果、核对实际素材和歌词哈希的探针。Electron 和 Browser HTTP 共用该夹具。离线 IPC 只放行夹具内明确登记的执行 ID。旧版对照也装入相同音频，两个报告的历史数量和文件字节数都须一致。

## 验证

Core Worker 使用同一 44 MiB WAV 和封面、两首引用相同材料的合成作品，各取九次测量中位数。

| 指标 | 原实现 | 候选 |
| --- | ---: | ---: |
| 单次执行详情 | 112.39 ms | 29.66 ms |
| 同时发起的计划列表 | 112.98 ms | 3.41 ms |
| 同时发起的串行状态查询 | 113.21 ms | 3.58 ms |
| WAV 与封面摘要读取 | 同步 4 次、2 次 | 后台各 1 次 |

五个定向用例先复现失败，最终候选全部通过。覆盖 WAV 暂停期间计划列表和停止仍可用、同尺寸音频损坏及修复、封面校验期间替换已完成检查的 WAV、备份恢复期间取消旧库详情，以及首次冷读托管音乐复用服务。连续素材变化的取证上限通过独立回归。对应测试在 `tests/performance/fanqie-download-worker.test.mjs` 和 `tests/performance/plan-detail-evidence-limit.test.mjs`，Worker 计时对照在同级构建目录 `plan-detail-io-qa-F1nf9w` 的 `baseline.txt` 和 `candidate-final.txt`。

沿用上一轮 10 首共享 WAV 的编译 Core 夹具，三次测量的详情中位数 540.43→34.50ms，排队的计划请求 540.83→3.30ms，音频读取 20→1 次。证据为 `performance-governance-plan-run-detail/run-detail-material-matched-baseline.json` 与该目录下的 `reviewed-direct-core/run-detail-material-matched-candidate.json`。

用同规模的 10 倍合成库验证最终候选。从计划历史打开带有 44 MiB 音频的单次结果至显示校验状态，隐藏 Windows Electron 约 56.6ms，浏览器 HTTP 约 57.8ms。两端绝对门槛通过，Windows 同口径对照 31/31。证据为该目录的 `reviewed-candidate-electron-10x.json`、`reviewed-candidate-browser-http-10x.json` 和 `reviewed-comparison-electron-10x.json`。

最终性能与查询回归共 177 项，176 项通过，1 项因主机文件符号链接策略跳过。类型检查和隐藏桌面构建通过。独立工作流编辑器门禁 4 项通过。另跑的完整计划操作界面测试 8 项通过、1 项失败，失败项是作词重试确认框断言。原始输出在该目录的 `performance-suite-reviewed.log`、`artist-focused-ci-reviewed.log` 和 `plan-workflow-ui-reviewed.log`。

后续厘清了旧作词重试断言和定向刷新时机，完整工作流界面已通过。[后续验证](2026-12-03-plan-operation-scoped-refresh.md)

## 范围与回退

本次后台读取用于查看单次执行。正式确认发布材料及外部提交沿用对应的独立核验入口。可成组回退详情 RPC、读取队列与离线夹具授权，作品和历史记录格式可继续使用。

本地确认材料的下一处基线使用同一 44 MiB 隔离音频。调用 `planCenter.confirmMaterials` 同步检查 WAV 四次，五次样本等待约 112–115ms，见 `plan-confirm-material-baseline.json`。正式作品库、已安装客户端和托管工作流仍待验收。
