# 发布历史旧番茄批次读取（2026-12-03）

## 原因与改动

最近一次 10 倍隐藏 Electron 旅程的 30,000 条合成发布记录冷读耗时 601.6 ms，其中 Core 600.42 ms，番茄文件源 367.0 ms，文件读取 310.9 ms。该夹具的番茄回执没有旧版下载批次元数据。旧回执若只记录批次 ID 和素材 ID，Core 原先会为每首歌依次检查同一套候选文件并逐条匹配素材。

- `src/core/fanqie-publication-history.ts` 在一次历史读取内，每个候选批次路径最多检查一次。路径顺序仍为 `download-runs/<batchId>/batch.json`、`download-batch.json`、`download-history/<batchId>.json`。索引保留相同素材 ID 和歌手的第一条记录，继续校验批次、账号、文件路径和文件格式。下一次 Core 实际读取重新检查旧版批次元数据，能发现修改或新增文件。上传回执目录快照仍按目录版本及 30 秒周期复验。
- `src/core/publication-history.ts` 和 `src/core/studio.ts` 将已测得的耗时直接交给 Core 阶段遥测。此前并发 I/O 的累计耗时可能超过 Core 进程运行时间，反推的开始时间为负，导致 `file-content-read-work` 等样本被丢弃。阶段标签、5 ms 最低采样时长、计数、trace ID 和脱敏边界沿用现有规则。`*-work` 表示并发操作的累计时长，`receipt-batch-wall` 表示实际经过的时间。
- 已有的单平台查询按来源跳过不相关的主要来源。腾讯音乐、QQ 音乐和酷狗音乐共享腾讯回执，旧版用户记录仍参与跨来源合并和渠道过滤。看板默认查询全部平台。

## 验证

Windows 上每组 10,000 条合成旧回执进行四次交替顺序冷读，各对照的回执 ID 和引擎结果相同。下表为中位耗时。对照使用内存构建复原本次改动前的读取逻辑，测试文件位于源码同级构建目录。

| 共享批次 | 批次文件检查次数 | 提示词元数据 | 番茄文件源 |
| --- | ---: | ---: | ---: |
| 存在 | 10,000 → 1 | 790.6 → 96.2 ms | 1,109.1 → 377.8 ms |
| 缺失 | 30,000 → 3 | 1,109.5 → 90.2 ms | 1,407.3 → 391.0 ms |

新增回归覆盖候选路径顺序、相同素材取首条、旧版 `items`、批次修改与新增，以及进程仅运行 30 ms 时仍记录 8 个并发读取累计 160 ms。两个测试在改动前均按预期失败。改动后发布历史相关的 17 项 Core 与无头 Chromium 用例及 TypeScript 检查通过。报告和日志位于 `../rainfall-studio-build/publication-history-readonly-audit/`，分别为 `batch-path-final-10x.json`、`targeted-red.log`、`targeted-green.log`。随后整套 10 倍隐藏 Electron IPC 旅程通过，记录了此前缺失的 `file-content-read-work` 阶段，证据为 `performance-governance-plan-history/candidate-electron-10x.json`。旧批次配对数值为合成文件源耗时，实际库、可视客户端与桌面交付待验收。

## 回退

若需回退，恢复番茄批次按回执读取以及 Core 基于起点的阶段接口调用，并移除两项对应回归测试。改动只涉及读取和遥测，无需恢复数据库或回执文件。
