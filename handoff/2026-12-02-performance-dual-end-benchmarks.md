# 双端性能基准续测（2026-12-02）

## 原因

继续执行全平台性能治理，并复核计划文档中“10 万作品完整快照仍待优化”的描述是否仍符合当前实现。使用当前隔离 Desktop build 和合成数据补采 Core 10x/30 样本、Browser Renderer 旅程及隐藏 Electron IPC 旅程。

## 结论与证据

- 当前工作区快照已排除作品、计划、任务、运行和历史等增长型表。10x Core profile 中 `Studio.snapshot()` P95 为 2.395ms，payload 4,546 bytes，Repository read telemetry 返回 22 行。文档中 2026-11-30 的 29.58MB 快照数字是优化前历史基线，不代表当前代码。
- 10x 合成库含 100,000 each works/runs/steps/exceptions/completions/units/operations/occurrences/evaluations/workflow-ledger rows、500,000 settings、50,000 text candidates、10,000 music candidates；30 次采样。Core profile 完成 42 个 probes。合成 SQLite 约 571.5MB，播种约 36.2 秒；这是一次性基准准备开销，不是客户端启动耗时。
- Chromium headless 使用 1,000 个合成计划和任务。计划/任务就绪 P95 为 408.1/368.4ms，搜索 P95 为 9.2/14.6ms，全部满足当前绝对门槛。
- Electron 隐藏窗口使用相同规模合成旅程。Main/Core dashboard/list RPC P95 为 27.3/25.7ms，Core 排队 P95 0ms，达到脚本 RPC 预算。隐藏窗口 click/frame P95 约 2 秒，工具报告明确标注由隐藏窗口 frame throttling 影响；不作为可视用户体验指标。
- Core profile 中 `repository.all.*`、基准命名空间 `settingsByPrefix.target` 和 `.legacy.*` 对照探针仍随总表规模变慢。这些是测量全扫描成本的控制组，不能单独证明生产页面调用了这些路径或本次卡顿由其造成。

## 涉及文件

- `docs/superpowers/plans/2026-11-30-platform-performance-governance.md`：将旧风险列表标记为初始假设，补入当前 10x/双端证据和验收边界。
- `scripts/performance/README.md`：记录复跑命令、样本规模、指标和报告位置。
- `docs/project/board.md`：更新 RF-032 进展及待验收项。
- `handoff/PROJECT-HANDOFF.md`：把最新基准作为新会话的性能治理入口。
- `handoff/2026-12-02-performance-dual-end-benchmarks.md`：本交接。
- 报告：`../rainfall-studio-build/performance-governance-audit-20261202/core-10x-30.json`、`renderer-journey.json`、`electron-journey.json`。

## 影响

本轮只更新方案/交接/基准说明并生成隔离报告，没有改业务源码、数据库 schema、正式作品或配置。没有读取真实 dataRoot、打开可见 Browser/Electron、更新桌面入口或触发 GitHub Actions。

## 验证

- Core synthetic 10x/30 完整运行，输出 42 个 probe 数据。
- Renderer headless journey `passed=true`，没有预算失败。
- Electron hidden journey `passed=true`，Main/Core RPC 和 Core queue wait 均低于脚本预算。
- 报告写入源码同级 `../rainfall-studio-build/performance-governance-audit-20261202/`。

## 未验证事项与下一步

- 当前 Renderer journey 是 headless Chromium，不是有桌面显示器下的可视 Browser；Electron journey 隐藏窗口结果不覆盖可视帧时延、操作手感和真实登录环境。
- GitHub Actions 尚未触发；还需要检查上传 artifact 和跨次基线比较实际通过。
- 真实数据库指针 `verified-desktop.json` 未找到，本轮不接触正式库。安装客户端的大库打开、WAL、文件扫描及真实设备性能仍缺证据。
- 下一步基于代码审计将全量查询逐个分类为交互路径、后台维护或导入/备份路径，并为可达的交互查询增加 no-full-scan 回归；对确认可达的未分页调用再做小范围改造，不依据 benchmark 对照组盲目改造。

## 回退

本轮无源码/数据行为改动。若需撤销本轮文档记录，可删除本文件，并移除计划、README、board 与项目交接中标题为“2026-12-02 双端基准续测”或对应续测的段落；保留报告以便复查，确认不再需要时单独清理本轮明确创建的报告目录。
