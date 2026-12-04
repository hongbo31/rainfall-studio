# 发布材料确认双端性能门禁

真实浏览器 HTTP 和隐藏 Windows Electron 共用 `--plan-history` 测试入口。最新一条合成计划执行关联 44 MiB WAV、PNG 封面和合成歌词。门禁填写授权依据、勾选确认并点击「确认材料并继续」，以页面显示歌词已对齐及已有用户声明作为结束点，上限 1,000 毫秒。随后从 Core 回读作品版本、三个素材摘要、授权依据和来源，核对用户声明已保存、供应商许可仍是未验证。浏览器还核对该次 HTTP 回包。Electron 核对 Main 和 Core 各收到一次确认。

- `scripts/performance/plan-center-history.mjs` 提供共享夹具和按钮旅程。`scripts/performance/benchmark-electron-journey.mjs` 与 `scripts/performance/benchmark-browser-http-journey.mjs` 接入真实入口及无网络检查。
- `src/shared/offline-acceptance.ts`、`src/main/bootstrap.ts` 使用临时性能目录中的独立 `performance-plan-material-item.json`，精确放行一个合成项目 UUID。双端均额外发起一次其他项目请求并验证离线入口拒绝。常规运行的发布授权条件沿用原流程。
- `scripts/performance/compare-electron-journey.mjs` 要求执行历史数量、WAV 和 PNG 字节数相等。旧 Electron 使用 `--seed-plan-history` 准备同样数据，由候选跑确认专项绝对门槛。上一版无 PNG 的报告需用新版脚本重建后再对照。既有测试文件覆盖缺失或非法允许项、错误项目和比较器不接受缺失封面口径。

| 本地 1 倍合成库 | 点击到显示已确认 | 单次 Main | 单次 Core |
| --- | ---: | ---: | ---: |
| 隐藏 Windows Electron | 90.6 ms | 37.5 ms | 37.1 ms |
| 无头浏览器实际 HTTP | 110.7 ms | — | — |

双端预算和越权拦截通过，旅程观察到渲染器远程请求拦截数为零。离线门禁和 Electron 比较器共 31 项通过，全仓 TypeScript 检查和独立桌面构建通过。原始证据为同级构建目录 `material-confirm-dual-gate/electron-1x.json`、`browser-1x.json`、`desktop-build.log` 和 `gates-green.log`。本次请求只保存合成库的本地授权声明，离线禁止供应商联机和正式提交。

最终构建在 10 倍合成库通过门禁。材料确认实际按钮到画面读回，隐藏 Electron 约 153ms、本地浏览器约 147.5ms。Windows 同口径比较 31/31，基线使用同大小 WAV 和封面重新造数。最终报告位于同级 `performance-governance-plan-material-confirmation` 中的 `final-electron-10x.json`、`final-browser-http-10x.json` 和 `final-comparison-10x.json`。托管 CI、正式作品库和可视安装版仍待验收。

回退可成组移除共享确认探针、私有材料清单的特许路由和封面比较字段，无需变更用户作品库或桌面入口。
