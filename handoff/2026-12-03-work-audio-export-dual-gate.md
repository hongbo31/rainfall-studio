# 原始音频配置下载双端门禁

Browser HTTP 与隐藏 Windows Electron 增加 `--work-audio-export`。两端用 `window.rainfall.exportFile` 送出 `rainfall:export` 的 `workAudio` 请求，带同一合成作品的 `workId`、`assetId` 和 `version: 'A'`。下载的是 46,137,388 字节 WAV，预期 SHA-256 为 `78dc7202e704486879ebb0fd6a3aa4851eba111ca7ba19fd28c7708f1d156380`。

专用临时容器下分别创建作品库和下载目录。离线许可只授权该清单中的作品、素材和 A 版，拒绝其他作品、其他素材、B 版、附带目的路径、封面和备份。Main 再核对 Core 的配置目录与物理临时目录一致，Core 下载快照收到同一目录约束。Browser 还以错误令牌实测空 `403`。

首次和重复导出各限 1,000 毫秒。宿主测试进程独立读取文件并核对 SHA-256，确认两次返回同一路径和文件身份、目录增加恰好一个成品且无暂存残留、原始 WAV、作品与素材记录及已有下载均保持原值。两端要求 Main 和 Core 各记录两次导出请求。

`scripts/performance/` 包含合成夹具、校验、两端旅程和 Electron 比较器。`src/shared/offline-acceptance.ts` 和 `src/main/bootstrap.ts` 接入专用离线范围，`tests/performance/` 覆盖错误输入、目录链接、路径逃逸、重复文件、损坏和状态变化。回退门禁时可移除本轮脚本和专用离线许可，正式导出由 Core 实现的交接记录说明。

PowerShell 7 从仓库执行，令 `$candidateBuild` 指向同级构建目录下的隔离 Desktop 构建，`$reportRoot` 指向同级报告目录。将 `TEMP` 和 `TMP` 设为报告目录下新建的临时目录。每组测量使用全新作品库和下载目录。较旧且无专用离线许可的应用可用 `--seed-work-audio-export` 建同样的库，Electron 比较器按大小与 SHA-256 检查夹具一致性。

```powershell
node --test tests/performance/work-audio-export-scope.test.mjs tests/performance/work-audio-export-journey.test.mjs tests/performance/electron-journey-gate.test.mjs
node scripts/performance/benchmark-electron-journey.mjs "--desktop-build=$candidateBuild" "--output=$reportRoot/electron-1x.json" --scale=1 --timestamp-profile=unique --work-audio-export
node scripts/performance/benchmark-browser-http-journey.mjs "--desktop-build=$candidateBuild" "--output=$reportRoot/browser-http-1x.json" --scale=1 --work-audio-export
node scripts/performance/compare-electron-journey.mjs "$reportRoot/baseline-electron-1x.json" "$reportRoot/electron-1x.json" "$reportRoot/comparison-electron-1x.json"
```

三套定向测试合计 35 项通过，`node_modules/.bin/tsc.cmd --noEmit` 通过。1 倍隔离门禁中，两端都通过六种越权请求、文件校验、现有数据保留和两次 Main/Core 请求检查，拦截的远程请求为零。Electron 同机比较 33 项通过。

| 入口 | 首次导出基线 → 候选 | 重复导出基线 → 候选 |
| --- | ---: | ---: |
| 隐藏 Windows Electron | 103.5 → 66.3 ms | 128.4 → 50.1 ms |
| 无头 Chromium HTTP | 90.5 → 73.6 ms | 129.0 → 53.1 ms |

基线使用同一 Main 和前一轮已修复输入兼容性的 `performance-governance-media/handoff-candidate/core.cjs`。更早的 `final-desktop/core.cjs` 在两端均复现了严格 schema 拒绝 `assetId` 后的 `OPERATION_FAILED`。原始报告和日志位于同级 `rainfall-studio-build/work-audio-export-dual-gate/`，对照报告文件名以 `verified-baseline-` 和 `verified-` 开头。两个早期失败日志以 `baseline-` 开头。

补齐离线清单版本核对后重新构建，两端重跑通过。隐藏 Electron 首次和重复分别为 72.7、51.4 毫秒，无头 HTTP 为 86.3、56.5 毫秒。报告为 `source-electron-1x.json` 和 `source-browser-http-1x.json`。

旧应用的 `--seed-work-audio-export` 运行通过，报告包含相同大小与 SHA-256。与候选比较时，31 个共同指标通过，报告标记缺少旧版两项导出时长。报告为 `seed-only-electron-1x.json` 和 `seed-only-comparison-electron-1x.json`。

10 倍运行叠加计划历史、任务启停、计划选择、任务历史和任务状态筛选，双端完整候选门禁通过。隐藏 Electron 首次和重复分别为 69.5、53.9 毫秒，无头 HTTP 为 121.1、54.4 毫秒。报告为 `source-electron-10x.json` 和 `source-browser-http-10x.json`。

10 倍旧应用按 CI 参数播种同样的夹具，Electron 比较的 31 项共同指标通过。报告为 `seed-only-electron-10x.json` 和 `seed-only-comparison-electron-10x.json`。

真实库、可见客户端、真实账号和托管 CI 待验收。
