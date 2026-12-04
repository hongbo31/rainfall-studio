# 作品音频选择与计划原始录音绑定双端门禁

`--plan-history` 保留计划历史分页、已有材料确认、PNG 封面和歌词历史读取。10 倍夹具仍播种 30,000 条无关歌词版本。在 A 音频外增加第二份等长的 44 MiB WAV，两份录音的摘要不同。旧版 `--seed-plan-history` 也创建相同的两份 WAV，基线仍只走已有的可比测量入口。比较器核对第二份 WAV 的尺寸，较早采集的基线需使用本版脚本重新播种。

隐窗 Electron 和无头浏览器用相同脚本调用 Core。材料确认完成后，核对另一处合成计划项尚未绑定，再依序绑定原始 A/B 音频、在计划中选 B、在作品中切回 A。每项桥接请求的上限为 1,000 毫秒。读回校验覆盖作品修订、两份录音摘要、选中状态，以及切换后的歌词对齐失效。Electron 核对 Main 和 Core 各收到一次合法写入。浏览器经本地已认证 HTTP 核对回包。

性能场景用 `performance-audio-selection.json` 明确限定一首合成作品和一个合成计划项。测试拒绝四次错误作品或执行项请求。用于读回的第二条计划执行也校验清单 ID。常规离线验收继续按原规则使用本地作品音频选择。

| 本地 1 倍桥接 | 绑定原始录音 | 计划选 B | 作品切回 A |
| --- | ---: | ---: | ---: |
| 隐藏 Windows Electron | 64.5 ms | 61.5 ms | 32.0 ms |
| 无头浏览器真实 HTTP | 62.2 ms | 64.1 ms | 33.9 ms |

1 倍接线构建的两端门禁通过。非法调用均被拒绝，读回复核通过，网络拦截计数为零。比较器及离线单测共 35 项通过，其中隔离重新构建的离线套件 7 项通过。TypeScript 检查及独立桌面构建通过。样本使用接线验证的 Core 包，最终候选的 10 倍数字以根任务复测为准。原始报告位于同级 `rainfall-studio-build/audio-selection-dual-gate`，包括 `browser-1x.json`、`electron-1x.json`、`unit.log`、`offline-isolated.log`。

| 最终 10 倍桥接 | 绑定原始录音 | 计划选 B | 作品切回 A |
| --- | ---: | ---: | ---: |
| 隐藏 Windows Electron | 59.9 ms | 55.8 ms | 37.7 ms |
| 无头浏览器真实 HTTP | 60.5 ms | 62.2 ms | 39.8 ms |

最终两端门禁和 Electron 同机比较 31 项通过。新界面测试在浏览器模式和桌面渲染模式各挂载一次真实计划录音组件，通过模拟 RPC 验证换件后显示新试听地址、清除旧确认、提交新素材哈希。见[Core 及退出采集修复](2026-12-03-audio-selection-background-verification.md)。

变更集中在 `scripts/performance/plan-center-history.mjs`、两端 journey、Electron 比较器、离线权限和对应测试。回退时一并恢复脚本、清单权限和门禁测试。合成录音仅存于临时库。真实作品库、可视 Windows 客户端和托管 CI 仍待验证。
