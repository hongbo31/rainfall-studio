# 下载发布材料包双端门禁

浏览器 HTTP 和隐藏 Electron 通过 `window.rainfall.exportFile("materials", { batchId })` 使用发布诊断的配置下载入口。专用离线清单只允许一个合成批次，Main 核对临时下载目录并把同一约束传给 Core。两端实测拦截另一个有效批次、附加下载路径、备份和封面导出。浏览器错令牌须返回空 `403`。

五份不同的冻结作品快照共用一个 44 MiB WAV 和一个 PNG。第六个发布单元复用第一份快照，实际草稿已更新至第二版。测试进程用 `yauzl` 打开 ZIP，独立核对 32 个条目、批次哈希、单元与快照目录映射、两种歌词、元数据、发布载荷以及所有 WAV 与 PNG 的字节数和 SHA-256。目录增加一个 ZIP。此前下载、源文件、冻结批次和最新草稿均保持原值，响应标记 `uploaded:false`。同次门禁可运行原始音频下载，使用同一个物理隔离夹具，且检查原始音频成品保留。

归档限 2,000 毫秒。导出请求发出后等 25 毫秒，再经同一桥接发出 `snapshot.revision`，该查询须在导出返回前完成且低于 250 毫秒。两端要求 Main 和 Core 各记录一次真实导出，Core `materials.export` 须报告两个唯一源素材。

## 复测

使用 PowerShell 7，将 `$candidateBuild` 和 `$reportRoot` 指向同级构建目录中的隔离构建和报告目录，并将 `TEMP`、`TMP` 指向新建的隔离临时目录。两个旅程各启动全新数据库和下载目录。

```powershell
node --test tests/performance/materials-export-journey.test.mjs tests/performance/work-audio-export-scope.test.mjs tests/performance/work-audio-export-journey.test.mjs tests/performance/electron-journey-gate.test.mjs
node scripts/performance/benchmark-electron-journey.mjs "--desktop-build=$candidateBuild" "--output=$reportRoot/electron-1x.json" --scale=1 --timestamp-profile=unique --work-audio-export --materials-export
node scripts/performance/benchmark-browser-http-journey.mjs "--desktop-build=$candidateBuild" "--output=$reportRoot/browser-http-1x.json" --scale=1 --work-audio-export --materials-export
```

旧构建使用 `--seed-materials-export` 配平夹具。将本轮带离线范围的 Main 与上轮 `performance-governance-audio-export/measured-desktop/core.cjs` 组合，可用 `--materials-export --measure-materials-export-baseline` 记录旧队列等待和 ZIP 证据。该模式仍核对归档与桥接，不要求旧 Core 上报新阶段或提前完成查询。Electron 比较器按单元数量、独立快照数、WAV 和 PNG 尺寸及哈希检查两侧夹具。

## 同机结果

1 倍基线与候选都通过归档校验和离线范围检查。基线的状态查询在归档返回后完成。候选的状态查询在归档返回前完成，Core 在每端均记录两个唯一素材，浏览器错令牌返回空 `403`。Electron 比较 35 项全部通过。

| 入口 | 归档基线 → 候选 | 同期状态查询基线 → 候选 |
| --- | ---: | ---: |
| 隐藏 Windows Electron | 742.6 → 586.1 ms | 713.6 → 2.6 ms |
| 无头 Chromium HTTP | 876.4 → 575.0 ms | 847.3 → 4.9 ms |

原始报告和日志位于同级 `rainfall-studio-build/materials-export-dual-gate/`。1 倍报告以 `baseline-`、`candidate-` 开头，比较报告是 `comparison-electron-1x.json`。定向单元测试合计 40 项通过。

同一候选快照的 10 倍组合门禁同时运行发布材料包、原始音频、计划历史和任务检查。Browser 整体通过，归档 557.4 毫秒，同期查询 5.2 毫秒。隐藏 Electron 归档 714.7 毫秒，同期查询 3.5 毫秒，材料包门禁通过。Electron 整体报告在 18 次 Core tick 中记录一次计划中心阶段耗时 152.5 毫秒，造成 tick P95 和 P99 均为 156.1 毫秒，超过原预算。10 倍报告为 `candidate-browser-http-10x.json` 和 `candidate-electron-10x.json`。本节配对结果的构建早于最终 Core 对 ZIP 暂存字节和条目时间的补充检查。

改动位于 `scripts/performance/`、`tests/performance/`、`src/shared/offline-acceptance.ts` 和 `src/main/bootstrap.ts` 的离线许可入口。回退门禁可撤除该材料包选项和离线批次许可。正式导出实现的回退以 Core 交接为准。验证使用无头浏览器和隐藏 Windows 窗口。可见界面、正式数据、真实账号和托管 CI 待验收。
