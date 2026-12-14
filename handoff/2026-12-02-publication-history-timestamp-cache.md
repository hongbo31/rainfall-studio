# 发布历史时间戳解析缓存（2026-12-02）

## 原因与改动

全平台历史旅程已将 SQLite 和 JSON 解析成本压到约 15ms，但每次自动刷新仍会为重复的 `createdAtText`、`submittedAt` 和更新时间重新运行正则与 Luxon 时区解析。番茄、汽水和腾讯同一批中的时间值经常重复，刷新时值也保持不变。

在 `src/core/publication-history.ts` 增加 512 项上限的 LRU 时间戳解析缓存。键包含时间来源与原始字符串；缓存成功值和无效值。缓存仅存储纯解析结果，不缓存查询、账户、回执或页面数据，容量固定；官方时间与本地记录时间仍作为不同来源处理，解析规则和时区格式未变化。

同步修改 `scripts/performance/benchmark-electron-journey.mjs` 生成两类时间分布，`scripts/performance/compare-electron-journey.mjs` 拒绝跨分布比较，`tests/performance/electron-journey-gate.test.mjs` 覆盖分布不匹配，`.github/workflows/performance-regression.yml` 分别运行两组 baseline/candidate。`handoff/PROJECT-HANDOFF.md`、`docs/project/board.md`、治理计划与性能 README 同步记录。

本轮变更文件：`src/core/publication-history.ts`、`scripts/performance/benchmark-electron-journey.mjs`、`scripts/performance/compare-electron-journey.mjs`、`tests/performance/electron-journey-gate.test.mjs`、`.github/workflows/performance-regression.yml`、`scripts/performance/README.md`、`docs/superpowers/plans/2026-11-30-platform-performance-governance.md`、`docs/project/board.md`、`handoff/PROJECT-HANDOFF.md`、本交接记录。没有修改数据库 schema、真实作品或账号数据。

## 性能证据

发现旧全平台夹具中的时间戳重复度高，单一分布可能夸大缓存效果。因此 Electron 夹具和 Windows 性能 workflow 现分别测量 `repeated`（同一批同时间）与 `unique`（每条记录有不同时间）两种分布；比较器记录分布，只有相同分布的 baseline/candidate 才比较历史与总 RPC。每个平台 1,000 条番茄/汽水/腾讯回执、20 次热读。两个配对都通过 14/14：

| 时间分布 | 指标 | 基线 → 候选 |
| --- | --- | --- |
| repeated | 热读 bridge P95 | 74.9 → 32.2ms |
| repeated | `publish.history` Main/Core P95 | 112/68.8 → 47.3/31.0ms |
| repeated | Main/Core 总 RPC P95 | 75.1/66.2 → 44.7/27.4ms |
| unique | 热读 bridge P95 | 83.8 → 70.3ms |
| unique | `publish.history` Main/Core P95 | 99/82.4 → 116.7/69.4ms |
| unique | Main/Core 总 RPC P95 | 91.1/55.7 → 81.9/66.1ms |

唯一时间戳候选的 Main `publish.history` P95 增加 17.9%，低于比较器的基线 +25% + 5ms 门槛；Core `publish.history` P95 下降。两种分布均低于 250ms 热读绝对门槛，Core queue wait 为 0。早先一轮 190.8ms 的单次基线有明显波动，不再用作稳态结论；此处采用本轮同机配对结果。比较报告分别为 `../rainfall-studio-build/performance-publication-history-all-platform-20261202/comparison-profile-repeated.json` 和 `comparison-profile-unique.json`，原始报告前缀为 `electron-baseline-*` 与 `electron-candidate-*`。

Windows workflow 已把这两种配对加入发布前门禁。完整性能套件在夹具与比较器改动后 53 项中 52 通过、1 项因 Windows 主机策略禁止创建文件 symlink 而跳过、0 失败；全仓 `tsc` 和 Prettier YAML parser 检查通过。隔离 Desktop build 与无头 Chromium 页面旅程在本轮改动前已通过；本轮脚本改动未改变 Renderer 或 Desktop bundle。无头 Chromium 报告：`../rainfall-studio-build/performance-publication-history-all-platform-20261202/renderer-after-timestamp-cache.json`。

## 影响、未验证事项

只改变 Core 发布历史记录时间的纯解析缓存和离线性能夹具/比较器。筛选、排序、歌名、日期显示、来源优先级及时区行为不变。性能报告使用临时合成数据、无头 Chromium 与隐藏 Electron；未读取真实作品库、账号或正式 dataRoot，未触碰安装客户端或桌面入口，也未运行 GitHub Actions。隐藏窗口测到 IPC/SQLite/RPC，不代表可视 Electron 帧耗时。唯一时间戳数据下 Main history P95 有 17.9% 的配对增加但未越过回归门槛，仍需观察多种规模；缓存命中比例取决于用户数据中的重复时间值，容量固定为 512 项。

## 回退

删除 `timestampCacheLimit`、`timestampCache` 和缓存包装逻辑，恢复原 `timestamp` 函数直接调用解析体；无需数据迁移，也无需清理用户数据。基准和门禁不依赖该缓存，可保留以持续追踪发布历史性能。
