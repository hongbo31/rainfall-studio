# Renderer 搜索与中心首访基准修正（2026-12-02）

## 原因

10 倍合成任务搜索曾测到约 578ms。检查后发现 Renderer journey 的 fake IPC 对每个任务都重新扫描完整计划数组，额外制造了平方级测试成本；生产任务列表由 SQLite 分页/搜索。另一个状态问题是搜索完没有恢复完整列表，后续路由采样会停在搜索结果中。旧数字不能解释成产品搜索延迟。

## 修改

- `scripts/performance/benchmark-renderer-journey.mjs`：合成桥接预建 `plansById` 和任务搜索文本索引；关联计划按 ID 取值，避免每行重复遍历计划数组。
- 搜索采样每次等待精确目标行，30 个不同标题各测一次并计算 P95；采样后恢复搜索输入及完整列表。
- 单独记录从总览首次进入计划中心、任务中心的耗时；之后再做 30 次热态路由切换并计算 P95，首访样本不混入热态分布。
- 报告 schema 更新至 `rainfall.renderer-journey-performance.v2`。首次中心访问和热态 ready P95 预算各 1,000ms，计划/任务搜索 P95 预算各 750ms。比较器要求 30 个搜索样本，继续执行 `baseline +35% +150ms` 的相对预算和绝对预算。
- `tests/performance/renderer-journey-gate.test.mjs` 覆盖首访绝对预算、搜索采样完整性、10x 任务搜索预算和相对回归判断。

## 验证

- `node --check` 两个基准脚本通过；`node --test tests/performance/renderer-journey-gate.test.mjs`：8/8 通过。
- 使用隔离 Desktop Renderer、无真实数据库/网络，在 1x（各 1,000 条）和 10x（各 10,000 条）各跑 30 次 Chromium journey；两份报告通过 7/7 指标比较。
- 1x：计划/任务首次进入 421.3/354.1ms；独立热态 ready P95 115.5/137.8ms；搜索 P95 7.6/285.0ms。
- 10x：计划/任务首次进入 416.7/368.7ms；独立热态 ready P95 98.7/104.2ms；搜索 P95 6.5/286.9ms。
- 任务详情展开只调用 `publicationTasks.progress`，没有额外 dashboard 刷新；1x/10x 测量为 76.6/73.8ms。计划详情没有 dashboard 全量读取，分别为 139.1/136.5ms。
- 报告和比较 JSON 保存在源码同级隔离构建目录 `../rainfall-studio-build/performance-governance-continued-20261202/`，文件名以 `renderer-journey-final-` 和 `renderer-journey-comparison-final-` 开头。

## 影响和限制

本轮只修正合成 IPC fixture、采样语义与门禁，没有改生产 UI、SQLite 查询或应用行为。因此此前偏高的测试值被纠正，不代表用户产品因此变快。任务搜索约 284ms 采样包含现有约 250ms debounce 等待；它不是纯过滤 CPU 时间。数据来自 headless Chromium 和预构建 Renderer，不代表可见窗口帧延迟、真实作品库、桌面点击响应或不同主机表现。

没有启动可见客户端，没有读取或修改正式 dataRoot，也没有执行 GitHub Actions。可视 Browser/Electron、真实桌面与 CI 仍待验证。平台性能治理继续进行。

## 回退

如需恢复旧基准口径，可回退本轮对 `benchmark-renderer-journey.mjs`、`compare-renderer-journey.mjs` 和 `renderer-journey-gate.test.mjs` 的改动，并同步撤下本记录及 README/计划/台账条目。不要触碰源码同级 `rainfall-studio-build` 中既有用户作品或桌面数据；本轮报告只属于临时 synthetic 输出。
