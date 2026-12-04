# 发布历史 IPC 阶段诊断（2026-12-02）

## 结论与实现

为隔离 Electron journey 增加 traceId 关联：每个 Core RPC 的总耗时可与同一请求的 SQLite 总耗时、SQL/JSON 耗时、查询数和返回行数配对；额外报告扣除数据库后的非数据库时间。另为 `publish.history` 加入低频慢阶段采样，当前涵盖账号、番茄文件回执、番茄计划回执、Tencent、汽水、旧用户回执及筛选/排序/分页。只记录耗时达到 5ms 的阶段，事件仅含固定阶段名、耗时和 traceId，不记录作品名、路径、账号或查询输入。

## 验证证据

- 临时合成库含 1,000 条番茄 JSON 回执，通过隐藏 Electron Renderer → preload → Main → Core 运行 8 次串行 `publish.history` 查询；无可见窗口、无外网、无正式数据根。
- 最终报告：bridge/Main/Core P95 143.7/142.7/142.4ms，Core queue wait 0ms；数据库 P95 1.2ms，非数据库 P95 141.5ms。`publish.history.fanqie-files` 阶段 P95 138.2ms（9 次）。其余慢阶段低于 5ms，因此未写入阶段样本。总体仍低于 1,000/500/300/50ms 门槛。
- 这把下一轮调查范围收敛到番茄文件回执阶段；目前阶段边界仍包含缓存重验/文件读取、回执映射和时间字段归一化，尚不能把 138.2ms 全部归因于单一内部操作，也未在本轮改动缓存时效或作品读取语义。
- `node --test tests/performance/*.test.mjs`：51 项，50 通过、1 项因 Windows 主机策略不允许创建文件 symlink 而跳过，0 失败。
- `node node_modules/typescript/bin/tsc --noEmit --pretty false` 通过；隔离 Desktop build 通过；隐藏 Electron journey `passed=true`。

## 文件、影响和边界

- `src/core/studio.ts`、`src/core/publication-history.ts`、`src/main/performance-telemetry.ts`：增加安全 allowlist 内、带 trace 的慢阶段样本。
- `scripts/performance/benchmark-electron-journey.mjs`：输出数据库与非数据库耗时、查询覆盖率和 Core 阶段 P95。
- `tests/performance/electron-health-summary.test.mjs`、`tests/performance/main-performance-telemetry.test.mjs`：检查 trace 配对、非数据库残差和阶段事件白名单。
- 结果报告：`../rainfall-studio-build/performance-publication-history-diagnostics-20261202/electron-journey-final.json`。

没有打开真实客户端、真实平台、用户数据库或桌面指针；没有运行 GitHub Actions。隐藏 Electron 点击/frame 耗时受节流，不能用来衡量用户可视体验。下一步应分别稳定测量缓存冷读和热读，细分目录扫描、文件 stat、JSON cache miss 与映射成本，再决定是否改读取策略。

## 回退

若需撤回诊断，可恢复上述运行时代码中的 `core-query-phase` 事件及 `recordCorePerformancePhase`，并移除 benchmark 汇总和对应测试；不涉及业务数据格式、数据库迁移、生产作品或配置。
