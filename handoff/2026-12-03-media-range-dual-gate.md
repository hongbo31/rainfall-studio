# 试听范围请求双端门禁

`--plan-history` 增加一份独立的 44 MiB 合成 WAV 和一份 96 字节 WAV。后者的文件内容和数据库登记哈希不同，尺寸相同。两份素材均写入隔离库，使用已有的媒体路由。`--seed-plan-history` 播种同样的文件，Electron 比较器要求基线和候选的两份文件尺寸一致。

两端先并发读取独立录音的文件头和跨 22 MiB 边界的中间段，再读取尾段和故意越界的范围。三次 `206` 核对 `Content-Range`、`Content-Length`、`Accept-Ranges`、音频 MIME 和完整响应字节。`416` 须返回正确的总尺寸和空响应，损坏录音须返回 `404` 和通用错误。无头 Chromium 用页面发出带令牌的同源 HTTP 请求，另外验证错令牌返回空 `403`。隐藏的 Windows Electron 用 Main 的 `net.fetch` 走应用登记的 `media://` 协议。冷、热两批各有 1,000 和 500 毫秒预算。同一试听窗口须记录一次 44 MiB 的 `media.assetVerification` 全文件校验。

代码位于 `scripts/performance/media-range-journey.mjs`、`plan-center-history.mjs`、两端 journey、Electron 比较器及配套测试。测试覆盖字节错误、错误响应泄露部分内容、请求并发、超长响应取消、缺失或重复校验事件和夹具不匹配。回退门禁时，恢复这些脚本、测试和 `scripts/performance/README.md` 中对应说明。

在 PowerShell 7 运行 `node --test tests/performance/media-range-journey.test.mjs tests/performance/electron-journey-gate.test.mjs`，33 项通过。浏览器和 Electron 的旧包实际请求均通过响应检查，两个完整门禁都因旧包没有 `media.assetVerification` 事件退出 1。1 倍旧包的隐藏 Electron 冷、热两批各为 60.3、57.3 毫秒。无头 Chromium HTTP 为 58.5、58.9 毫秒。浏览器错令牌请求返回空 `403`。原始报告和日志存于同级 `rainfall-studio-build/media-range-dual-gate/`，旧包报告为 `baseline-*-1x-cross-block.json`。

1 倍候选通过两端完整门禁，Electron 同机比较 31 项通过。候选包含分块校验和共用媒体流，使用随后补充文件结尾读取上限之前的构建快照。两端均记录 5 次 Main 资产定位和 1 次 Core 全文件校验。浏览器错令牌继续返回空 `403`，网络拦截计数为 0。候选报告为 `candidate-electron-1x.json`、`candidate-browser-1x.json` 和 `electron-comparison-1x.json`。

| 1 倍候选 | 并发冷批 | 热批 | Core 完整校验 |
| --- | ---: | ---: | ---: |
| 隐藏 Windows Electron | 56.5 ms | 3.9 ms | 49.81 ms |
| 无头 Chromium HTTP | 53.6 ms | 6.6 ms | 46.41 ms |

复测命令如下，`$previousBuild` 和 `$candidateBuild` 指向隔离桌面构建，`$reportRoot` 指向同级构建目录中的报告目录。将 `TEMP` 和 `TMP` 指向该目录中的临时文件夹。

```powershell
node scripts/performance/benchmark-electron-journey.mjs "--desktop-build=$previousBuild" "--output=$reportRoot/compare-baseline-electron-1x.json" --scale=1 --timestamp-profile=unique --seed-plan-history
node scripts/performance/benchmark-electron-journey.mjs "--desktop-build=$candidateBuild" "--output=$reportRoot/candidate-electron-1x.json" --scale=1 --timestamp-profile=unique --plan-history
node scripts/performance/benchmark-browser-http-journey.mjs "--desktop-build=$candidateBuild" "--output=$reportRoot/candidate-browser-1x.json" --scale=1 --plan-history
node scripts/performance/compare-electron-journey.mjs "$reportRoot/compare-baseline-electron-1x.json" "$reportRoot/candidate-electron-1x.json" "$reportRoot/electron-comparison-1x.json"
```

验证范围为隔离素材、无头浏览器及隐藏 Windows Electron 协议。可见界面、实听、真实作品库、真实账号及托管 CI 待验收。
