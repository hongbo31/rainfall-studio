# Electron IPC 基线回归门禁（2026-12-02）

## 原因

现有性能 workflow 已对 Browser renderer 旅程和 1x/10x Core 数据库探针做基线/候选比较，但 Electron Main/preload/Core 旅程只有候选绝对预算。Main/Core 的跨进程查询即使没有越过绝对上限，也可能相对基线明显变慢。

## 改动

- `scripts/performance/benchmark-electron-journey.mjs`：导出统一绝对预算；加入 `--source-root` 参数，让同一候选版 journey harness 分别运行基线和候选 Desktop build，并使用各自锁定依赖/Electron。
- `scripts/performance/compare-electron-journey.mjs`：比较 Main/Core 汇总 RPC、三个中心关键 RPC（dashboard、task page、task progress）及 Core queue wait；相对预算为基线 +25% + 5ms，并继续要求候选满足绝对预算 500/300/50ms。校验 schema、runtime、fixture 与必需 probe。
- 首次遇到无 IPC telemetry 的旧基线时，报告显式标记 `baselineComparable=false` 和缺失指标，仅以候选绝对门槛启动；基线带齐 probe 后自动执行完整相对比较。
- `.github/workflows/performance-regression.yml`：先创建隔离 baseline worktree，再安装基线锁定依赖；随后构建 baseline Desktop、分别执行同一 Electron journey，并上传 baseline/candidate/comparison JSON。
- `tests/performance/electron-journey-gate.test.mjs`：覆盖通过、相对退化、从超预算旧基线恢复、旧基线缺 telemetry、非兼容 fixture/运行环境/指标等情形。

## 验证

- 比较器测试 5/5 通过；合并性能/Core/Renderer 调度套件 89 项中 88 通过、0 失败、1 项因 Windows 主机 symlink 策略跳过。
- 候选隔离 Electron hidden journey 通过，1,000 计划/任务合成数据：Main/Core RPC P95 22.0/21.3ms，Core queue wait P95 0ms；关键 Main RPC 为 dashboard 28.1ms、task page 6.4ms、progress 1.3ms；Core 分别 25/6/1ms。
- 将本次 Electron report 同自身做 CLI 比较，9/9 probe 通过，只验证报告读取与比较器 wiring；这不是 baseline/candidate 性能比较。
- 静态检查确认 CI 步骤顺序为创建 baseline worktree 后再安装依赖。当前环境没有可用的 YAML parser/actionlint，workflow 语法及 GitHub runner 执行仍待 CI 验证。
- GitHub Actions 尚未执行；baseline Desktop 真实比较将在 workflow 的同一 Windows runner 上进行。当前隔离 Desktop build 在 `../rainfall-studio-build/performance-plan-publication-read-20261202/desktop`，hidden journey 报告在该 sibling build 的 `electron-candidate.json`。

## 影响与未验证

只增加合成数据构建、测量和 CI 门禁；不访问用户作品库、账号库或外网音乐平台。Electron hidden window click/frame 约 2 秒，属于隐藏窗口节流，仍仅作诊断，不纳入 RPC 回归预算。全仓类型检查仍有 `src/main/plan-pule.ts` 3 条诊断，未触发 GitHub CI 或更新桌面入口。

## 回退

若 baseline Electron 构建过于昂贵或不稳定，可从 workflow 移除基线 npm install/build/journey/comparison 步骤，保留候选 Electron 绝对预算；删除 comparer 和对应 tests 即可。此回退不涉及产品数据或 SQLite schema。
