# 歌词版本增长的双端性能门禁

计划历史性能夹具会为目标作品保留 3 个正式 `saveWork` 产生的歌词版本，按每条合成计划对应 3 个无关版本播种。10 倍夹具有 30,000 个无关作品版本。保留原有 44 MiB WAV、PNG、计划历史翻页、执行详情和本地材料确认。材料确认成功后调用 `lyrics.preview`，校验版本顺序、父子关系、当前清理文本、音频摘要和已确认的歌词对齐。

- `scripts/performance/plan-center-history.mjs` 提供共享夹具、真实桥接测量和版本结果校验。浏览器核对 `/rpc` 返回的 JSON 和状态。隐藏 Electron 核对 Main、Core 及离线计数各收到 10 次预览。第一次预览单列，另取 9 个重复样本的 P95，预算 150 毫秒。
- `src/shared/offline-acceptance.ts` 和 `src/main/bootstrap.ts` 在合成性能临时目录用 `performance-lyric-preview-work.json` 放行一个正式格式的合成作品 ID。双端均发起不匹配的作品 ID 验证拒绝。离线 `lyrics.confirm` 保持拒绝，演练仍只执行已有合成材料的本地确认。
- `scripts/performance/compare-electron-journey.mjs` 对照检查两份报告的无关版本数和目标版本数。旧构建用 `--seed-plan-history` 播种同规模的数据，歌词预览探针只由候选用绝对预算校验。双方均未启用历史夹具的报告仍可比较。

| 本地 1 倍合成库 | 首次桥接预览 | 重复桥接预览 P95 | 确认材料 |
| --- | ---: | ---: | ---: |
| 隐藏 Windows Electron | 28.9 ms | 30.0 ms | 93.4 ms |
| 无头浏览器实际 HTTP | 35.7 ms | 33.1 ms | 135.0 ms |

两个合成旅程均通过，远程请求拦截数为零。隐藏 Electron 的 Main 和 Core 预览 P95 分别为 29.6 和 29.4 毫秒。前后复现日志记录缺少精确放行、不同歌词版本规模可被误比的两个回归均已修复，门禁和离线测试共 33 项通过。TypeScript 检查和独立桌面构建通过。原始文件位于同级构建目录 `lyric-history-dual-gate` 中的 `electron-1x.json`、`browser-1x.json`、`red.log`、`gate-tests.log`、`desktop-build.log`。

上轮最终 Desktop 构建用更新后的脚本重新播种，10 倍 Electron 对照包含 30,000 个无关版本、3 个目标版本和同尺寸 WAV 与 PNG。该对照运行通过，原始报告为同一目录的 `baseline-electron-10x.json`。候选 10 倍复测使用此报告对比通用路径。

最终候选 10 倍双端通过。隐藏 Electron 首次预览 28.2 毫秒、重复 P95 31.9 毫秒，本地浏览器分别为 36.9 和 41.1 毫秒。两端返回 3 个有序版本且拒绝读取非登记项目。Windows 同规模比较 31 项通过。最终原始报告位于同级 `performance-governance-lyric-history` 的 `final-electron-10x.json`、`final-browser-http-10x.json` 和 `final-comparison-electron-10x.json`。

正式作品库、当前安装版可视窗口及 GitHub 托管执行仍待验收。本轮验证只使用合成数据。回退可成组恢复双端脚本、比较器、合成清单授权和相应测试，不影响 SQLite 数据或作品资料。
