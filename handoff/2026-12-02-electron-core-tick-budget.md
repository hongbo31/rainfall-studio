# Electron Core tick 性能门禁（2026-12-02）

## 原因

Core 已记录 `studio.tick` 与慢阶段遥测，但 Electron 性能报告只汇总 RPC/查询，无法用同一隔离旅程验证本地调度 tick 预算。若 tick 同步扫描变慢，之前的 CI Electron 对照可能只看见计划/任务 RPC 影响，不能直接定位调度器耗时。

## 改动

- `scripts/performance/benchmark-electron-journey.mjs` 汇总 Core tick 的样本数、P95、P99、最大值、慢阶段最大值与错误数；没有 tick 样本或出现 tick 错误时旅程失败。
- `scripts/performance/compare-electron-journey.mjs` 对 Core tick P95/P99/慢阶段峰值增加绝对预算及 baseline +25% +5ms 相对比较：50/100/250ms。旧 baseline 缺少 tick 遥测时明确记录为不可比较，只跳过新相对指标，候选仍须满足绝对预算。
- `tests/performance/electron-health-summary.test.mjs` 与 `electron-journey-gate.test.mjs` 覆盖遥测汇总、回归拒绝和旧报告 bootstrap。
- `handoff/PROJECT-HANDOFF.md`、`docs/project/board.md`、治理计划和性能 README 同步记录。

## 验证

- Core tick/电子旅程定向测试 12/12 通过。
- `node scripts/build-desktop.mjs` 隔离构建通过，输出位于 `../rainfall-studio-build/performance-core-tick-20261202/desktop-build`。
- 隐藏 Electron journey 对 1,000 条合成计划、1,000 条合成任务和 3,000 条跨平台发布回执采集 62 个 tick：P95 25.3ms、P99/最大值 33.7ms；无 ≥100ms 的慢阶段样本、无 tick 错误，所有 Electron 预算通过。
- 完整 `tests/performance/*.test.mjs`：55 项中 54 通过、1 项因 Windows 主机策略禁止文件 symlink 跳过、0 失败。

## 影响与未验证事项

只扩展离线性能报告、比较器和测试；未修改 Core 调度业务实现、数据库 schema、计划/任务状态或用户数据。hidden Electron 旅程只证明隔离合成数据下的 Main/Core/SQLite 行为，不证明可视 Electron 帧率或用户真实库性能。此夹具含 1,000 个计划/任务；10 倍规模 Core 热路径仍由 Core synthetic benchmarks 覆盖，尚未将真实 `Studio.tick` 提升到 10 倍数据 Electron journey。GitHub Actions 尚未实际运行，真实 dataRoot 与可视桌面未验收。慢阶段遥测仅在 ≥100ms 记录；未记录表示样本没有达到 100ms 阈值。

## 回退

删除 `ELECTRON_JOURNEY_BUDGETS_MS` 中 `coreTick*` 项、`summarizeElectronTelemetry` 对 tick 的汇总和 `compare-electron-journey.mjs` 的 Core tick 指标/旧预算兼容分支，并恢复两项性能测试原断言。无需数据迁移或用户数据清理。
