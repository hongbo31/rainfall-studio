# 工作区备份恢复双端门禁

Browser HTTP 和隐藏 Windows Electron 通过 `window.rainfall.pickImport("backup")` 走实际导入桥接。离线清单只允许不带额外参数的备份选择。Main 固定临时容器的 `downloads/performance-workspace-restore.zip`，核对 ZIP 和目标 `production/library.sqlite` 的真实路径与文件身份。隔离夹具的导入绕过弹窗，正式导入仍使用系统文件选择。Browser 恢复期间允许已认证的 `snapshot` 和 `snapshot.revision`，同期作品写入须返回 `WORKSPACE_UNAVAILABLE`。

从实际 10 倍合成库复制一份独立备份源，加入五份不同的 44 MiB WAV、配套作品、已验证的合成账号、启用的计划与任务以及旧版审批。导入后以只读模式检查 SQLite 完整性、活跃 WAL、归档作品与平台回执、审批清除、计划停用和账号重新授权。验证 Core 保留的原库副本仍有原工作区标记和回执。逐一核对恢复 WAV、原 WAV、源数据库、输入 ZIP 和工作区私有标记的 SHA-256，并确认恢复审计记录写入相同 ZIP 哈希。应用桥接再次读取五件已恢复作品。

恢复限 5,000 毫秒。恢复发起后约 25 毫秒，经实际桥接发送 `snapshot.revision`，限 250 毫秒且需先于恢复完成。Main 与 Core 均须记录一次导入，Core 成功阶段 `backup.restore` 须记录五份唯一素材。Browser 另测错误令牌空 `403` 和同期写入阻拦。

## 复测

使用 PowerShell 7，将 `$candidateBuild` 和 `$reportRoot` 指向同级隔离构建与报告目录。将 `TMP`、`TEMP` 指向新建的隔离临时目录。恢复门禁与导出、任务启停和计划历史媒体范围门禁分开运行。

```powershell
node --test tests/performance/backup-restore-scope.test.mjs tests/performance/backup-restore-journey.test.mjs tests/performance/electron-journey-gate.test.mjs
node scripts/performance/benchmark-electron-journey.mjs "--desktop-build=$candidateBuild" "--output=$reportRoot/electron-restore-10x.json" --scale=10 --timestamp-profile=unique --backup-restore
node scripts/performance/benchmark-browser-http-journey.mjs "--desktop-build=$candidateBuild" "--output=$reportRoot/browser-restore-10x.json" --scale=10 --backup-restore
```

旧版 Electron 可用 `--seed-backup-restore` 配平素材路径和长度。使用本轮 Main 与旧 Core 对照时，额外传 `--measure-backup-restore-baseline` 仍验收库、文件及权限行为，并记录旧 Core 队列占用。两端都可运行该对照。

## 同机基线

同一工具链中的旧 Core 在隔离 10 倍库中完成了真实恢复。隐藏 Electron 恢复用时 69,472.6 毫秒，同期状态查询用时 69,447.0 毫秒。Browser HTTP 分别为 69,033.3 和 69,015.6 毫秒，错误令牌返回空 `403`，同期写入被拒。两端均核对了五份 WAV、恢复后的 WAL、原库与回执保留、源文件哈希、计划停用及账号重新授权。

报告位于同级 `rainfall-studio-build/backup-restore-dual-gate/`。旧 Electron 报告 `baseline-electron-10x.json` 记录超过 5 秒候选预算。首次 Browser 观察在默认等待时间超时，旧版专用测量延长观察时间后生成 `baseline-paired-browser-http-10x.json`，候选仍按原预算验收。

首次候选双端在 ZIP 随机读取时复现 `ERR_OUT_OF_RANGE`。隔离包堆栈显示 yauzl 销毁短范围流后共享文件句柄变为 `-1`。独立 Node 用例确认 `autoClose:false` 下销毁该流仍关闭句柄。Core 改用同一固定句柄的定位读取。失败日志和堆栈保留在同级报告目录的 `candidate-*-10x.log` 和 `restore-candidate-debug.stack`。

补齐定位读取后，`verified-*-10x.json` 验证恢复后的文件、WAL、回执、审计哈希和权限状态均正确。隐藏 Electron 的同期查询为 3.0 毫秒，Browser 为 8.4 毫秒，均早于恢复结束。该快照的两端总耗时为 16.22 秒和 16.57 秒，且成功阶段事件之外缺少 Core 请求记录，仍触发 5 秒绝对预算及桥接计数门禁。

Windows 性能工作流增加独立恢复步骤，旧版仅播种，候选分别实跑两个正常桥接。工作流 YAML 及该步骤的 PowerShell 语法均通过本机解析，恢复、备份与 Electron 比较定向套件共 53 项通过。

最终快照省去已停用计划和任务的重复写入，补全 Core 导入及六个阶段的遥测。空库搜索投影兼容修复后，两个桥接复测均通过。隐藏 Electron 整包及同期状态查询为 1,365.5、3.8 毫秒，Browser HTTP 为 1,319.2、8.9 毫秒。额外的 Electron 旧夹具兼容对照 31 项通过。报告在同级 `rainfall-studio-build/performance-governance-workspace-restore/final/`。[实现与回退](2026-12-03-workspace-restore-background.md)

改动位于 `scripts/performance/`、`tests/performance/`、`src/shared/offline-acceptance.ts` 和 Main 的恢复入口。可撤回恢复探针、配对比较和专用离线导入许可，Core 恢复实现按该轮记录回退。可见桌面、正式数据、真实账号及托管 CI 待验收。
