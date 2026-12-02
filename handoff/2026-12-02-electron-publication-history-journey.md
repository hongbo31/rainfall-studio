# Electron 上传历史 IPC 性能旅程（2026-12-02）

## 本轮结果

把数据看板的 `publish.history` 接进真实 Electron 性能旅程。测试在 `%TEMP%` 新建带离线验收标记的合成数据根，使用 production-mode Core 读取 1,000 个合成番茄上传回执，并通过隐藏原生窗口中的 Renderer、preload bridge、Main IPC 和 Core utilityProcess 读取第一页。离线白名单只允许本地只读方法，所有外网请求会被拦截；没有打开真实账号、平台页面或正式数据根。

8 次串行 bridge 查询均返回 1,000 条匹配记录、第一页 50 条。Electron 报告 `electron-journey-r2.json` 显示：

- Renderer → preload → Main → Core 的 `publish.history` P95：142.8ms
- Main RPC P95：141.7ms
- Core RPC P95：141.4ms，Core queue wait P95：0.1ms
- 门槛：bridge 1,000ms、Main 500ms、Core 300ms、queue wait 50ms；全部通过

与旧 Electron 报告配对时，共有的 Plan Center dashboard 比较 2/2 通过。旧报告缺少任务列表、任务进度和上传历史的同类样本，因此比较器标记 `baselineComparable=false`，跳过受请求覆盖面变化影响的总体 RPC P95 相对比较和缺失的逐项比较；候选绝对预算仍全部强制检查。该配对结果证明旧报告兼容与比较规则接线，不代表完整同覆盖基线已建立。

## 文件与验证

- `scripts/performance/benchmark-electron-journey.mjs`：临时合成回执、production-mode 隔离 Core、真实 bridge 读取、Main/Core 汇总及绝对预算。
- `scripts/performance/compare-electron-journey.mjs`：将 `publish.history` Main/Core 与 bridge P95 加入相对门禁；旧基线缺少完整 RPC 覆盖时不比较总体汇总。
- `tests/performance/electron-health-summary.test.mjs`、`tests/performance/electron-journey-gate.test.mjs`：覆盖遥测汇总、absolute-only 旧基线兼容和 RPC 覆盖不一致。
- 定向门禁测试：7/7 通过。
- 全部 `tests/performance/*.test.mjs`：50 项中 49 通过、1 项因 Windows 主机策略拒绝创建文件 symlink 而跳过，0 失败。
- 隔离 Desktop build：通过。
- Electron 隐藏窗口真实 IPC journey：通过，`passed=true`，零可见原生窗口。
- 同旧报告比较：候选通过；基线可比标志为 false，详情见 `journey-comparison-r2.json`。
- 构建、报告和临时合成库位于源码旁的 `../rainfall-studio-build/performance-publication-history-electron-20261202/`；journey 结束后只清理本次创建且经过前缀/父目录校验的 `%TEMP%` fixture。

本轮没有改 Renderer/Core 业务逻辑，没有改正式作品、账号、配置或桌面入口；没有运行全仓类型检查或 GitHub Actions。隐藏窗口的点击/frame 时间受到 Electron throttling，不能代替可视页面交互时长。

## 下一步与回退

继续给高频自动刷新读路径补相同的真实 Electron IPC 覆盖，并在 GitHub Windows workflow 实际运行成对基线。正式客户端及真实作品库仍需在权威 `verified-desktop.json` 可用且按桌面验收流程授权后另行测量。

回退只需恢复上述三个性能脚本/测试文件中新增的 `publish.history` fixture、指标与比较逻辑；没有数据库迁移或用户数据回滚。
