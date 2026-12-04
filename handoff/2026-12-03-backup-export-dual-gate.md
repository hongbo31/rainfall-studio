# 工作区备份导出双端门禁

Browser HTTP 与隐藏 Windows Electron 通过正常的 `window.rainfall.exportFile("backup", {})` 请求备份。带离线标记的专用夹具只允许空输入与固定的物理同级下载目录。Main 依照清单选择 `performance-workspace-backup.zip`，并在目标已有文件时回绝重试。无头验收直接用该目标调用 Core。正式入口仍在原位置使用系统保存对话框。

10 倍夹具含五个不同的 44 MiB WAV、对应作品、临时审批和一个合成私有文件。测试进程核对实际 ZIP 的 SHA-256、清单中的 SQLite 和五个录音的长度与 SHA-256，并以只读模式打开提取出的 SQLite 校验完整性、作品与素材记录及审批排除。源库的合成审批和作品仍可读，源 WAV、私有文件和已有下载按哈希保持原值。请求附加路径、诊断导出、空材料包和已占用目标的重试均被拒绝。Browser 测试错令牌返回空 `403`。

备份限 5,000 毫秒。发起备份后约 25 毫秒，通过同一实际桥接读取 `snapshot.revision`，限 250 毫秒且须先于备份返回。Main 与 Core 各须记录一次真正的备份，Core 的 `backup.export` 阶段须记录五份唯一素材。备份专用夹具与含有意损坏媒体的 `--plan-history` 夹具分别运行。

## 复测

使用 PowerShell 7，从仓库运行。将 `$candidateBuild` 和 `$reportRoot` 指向同级隔离构建和报告目录，并将 `TMP` 和 `TEMP` 指向新建的隔离临时目录。

```powershell
node --test tests/performance/backup-export-scope.test.mjs tests/performance/backup-export-journey.test.mjs tests/performance/electron-journey-gate.test.mjs
node scripts/performance/benchmark-electron-journey.mjs "--desktop-build=$candidateBuild" "--output=$reportRoot/electron-10x.json" --scale=10 --timestamp-profile=unique --backup-export
node scripts/performance/benchmark-browser-http-journey.mjs "--desktop-build=$candidateBuild" "--output=$reportRoot/browser-http-10x.json" --scale=10 --backup-export
```

旧版本可用 `--seed-backup-export` 配平 Electron 对比的素材路径、长度和摘要。将启用本轮离线许可的 Main 与 `performance-governance-materials-export/recovered-desktop` 旧 Core 组合，使用 `--backup-export --measure-backup-export-baseline` 可实测旧写队列中的状态查询延迟。这一模式执行完整归档检查，并记录旧 Core 缺少的阶段计数。

## 同机结果

10 倍候选通过双端完整门禁。候选的状态查询均在备份返回前完成，旧 Core 均在备份完成后返回查询。每端记录五个唯一素材、七个 ZIP 条目和五次拒绝。Browser 错令牌返回空 `403`，两端拦截的远程请求数均为零。

| 入口 | 备份耗时基线 → 候选 | 同期状态查询基线 → 候选 |
| --- | ---: | ---: |
| 隐藏 Windows Electron | 1,233.4 → 1,005.2 ms | 1,202.3 → 2.5 ms |
| 无头 Chromium HTTP | 1,250.9 → 1,019.2 ms | 1,215.6 → 13.0 ms |

Electron 配对比较通过 33 项。旧应用仅播种的比较通过 31 项共同指标，并标记旧报告缺少两项备份时长。原始报告和日志位于同级 `rainfall-studio-build/backup-export-dual-gate/`，基线报告以 `baseline-paired-` 开头，候选报告以 `candidate-` 开头。比较报告为 `paired-comparison-electron-10x.json` 和 `seed-only-comparison-electron-10x.json`。备份授权、档案校验和比较器的 38 项定向测试通过。

审批排除同时覆盖记录与字节。独立 SQLite 用例证明默认删除清空表后，数据库页仍可能保留合成审批标记。候选门禁检查表为空，并扫描提取后的真实 SQLite 文件确认合成审批 UUID 不在文件字节中。原有基线报告验证的是表记录排除。旧应用的 10 倍仅播种模式通过，报告 `seed-only-electron-10x.json` 含同五个素材条目。

相关改动在 `scripts/performance/`、`tests/performance/`、`src/shared/offline-acceptance.ts` 和 Main 的离线授权分支。门禁回退时撤除备份 opt-in、比较项和离线分支，正式备份实现按 Core 的交接回退。可见原生窗口、正式库、真实账号和托管 CI 待验收。
