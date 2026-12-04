# 历史录音选择的双端性能门禁

隐藏 Electron 和无头 Chromium 的 `--plan-history` 旅程通过实际 IPC 和已认证的本地 HTTP 分别调用 `work.selectAsset`。新场景独立于计划绑定和 A/B 切换，复用原夹具中两份摘要不同的 44 MiB WAV。合成作品起始已确认 A 录音的歌词，选择历史录音后，作品修订、歌词版本 ID 和素材历史保持原样。`works.readMany` 读回选中的素材 ID 和已清除的歌词确认。桥接请求上限为 1,000 毫秒。

`performance-work-asset-selection.json` 只在标记过的临时性能库生效，精确授权一组作品 UUID、素材 UUID 和 `audio_A`。两个入口各拒绝已有的另一首合成作品、同一历史列表的另一份录音和 `audio_B`。新版脚本的 `--seed-plan-history` 给旧构建写入相同夹具，旧构建仍跑已有的通用比较项目。

| 1 倍合成夹具 | 历史录音选择 | 错误范围拒绝 | 读回 |
| --- | ---: | ---: | --- |
| Windows 隐藏 Electron | 29.4 ms | 3/3 | 通过 |
| 无头 Chromium 实际 HTTP | 35.0 ms | 3/3 | 通过 |

Electron 的 Main 和 Core 各记录一条合法选择请求。两端远程请求拦截计数为零。旧构建按新版夹具重新播种，Electron 同机比较 31/31 通过，所有通用指标均可比较。原始结果位于 `../rainfall-studio-build/work-asset-history-gate`，包括 `electron-1x.json`、`browser-http-1x.json`、`baseline-electron-1x.json` 和 `electron-comparison-1x.json`。

验证命令与结果

- `node --test tests/offline-acceptance.test.cjs tests/performance/electron-journey-gate.test.mjs` 共 36 项通过。新增权限用例在实现前因合法请求被拒绝而失败，见 `offline-red.log` 和 `unit.log`。
- `./node_modules/.bin/tsc.cmd --noEmit` 和 `node scripts/build-desktop.mjs` 通过，构建输出指向同级构建目录内的 `candidate-desktop`。
- `node scripts/performance/benchmark-electron-journey.mjs --desktop-build=<候选> --output=<报告> --scale=1 --timestamp-profile=unique --plan-history`，旧构建用 `--seed-plan-history` 播种相同夹具。
- `node scripts/performance/benchmark-browser-http-journey.mjs --desktop-build=<候选> --output=<报告> --scale=1 --plan-history`，两端使用独立的临时合成库。
- `node scripts/performance/compare-electron-journey.mjs <基线报告> <候选报告> <比较报告>` 返回 `baselineComparable: true`。

涉及 `scripts/performance/plan-center-history.mjs`、`scripts/performance/benchmark-electron-journey.mjs`、`scripts/performance/README.md`、`src/shared/offline-acceptance.ts`、`src/main/bootstrap.ts` 和 `tests/offline-acceptance.test.cjs`。本交接验证桥接和持久化，GitHub Actions、可视 Windows 界面及真实账号和库待验收。回退本门禁时一并撤回双端夹具和权限改动，保留已有的 A/B 门禁及 Core 历史录音校验。
