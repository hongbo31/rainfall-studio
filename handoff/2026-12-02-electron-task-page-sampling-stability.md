# Electron 任务中心 IPC 采样稳定性（2026-12-02）

## 原因

Electron 旅程此前只从 UI 导航间接取得约十余个 publicationTasks.page 样本。对样本量较小的 P95 做基线相对比较时，偶发慢样本会使报告明显抖动。增加采样前，同一候选两次 Main 页 RPC P95 曾为 20.6ms 与 6.7ms；旧 baseline 页样本口径也与新旅程不同，不能据此判断真实回归。

## 改动

- scripts/performance/benchmark-electron-journey.mjs 在临时合成库中，经 Renderer preload bridge 对 publicationTasks.page 连续取 30 个有效样本；每个响应都校验总任务数和 50 条页面记录，并报告 bridge P95，绝对预算为 300ms。
- scripts/performance/compare-electron-journey.mjs 要求候选使用 30 样本配置；旧报告缺少该采样口径时，跳过任务页 bridge/Main/Core 相对比较以及受采样构成影响的汇总 RPC 比较，继续比较其他可比方法并保留候选绝对门槛。旧预算字段按当前预算表的已知子集兼容，候选仍必须精确采用完整当前预算。
- tests/performance/electron-journey-gate.test.mjs 覆盖采样配置不一致时的跳过行为、其余指标继续比较，以及任务页 bridge 的绝对预算。

## 验证

- Electron journey gate 定向测试 12/12 通过；全部性能测试 57 项中 56 通过、1 项因 Windows 主机策略禁止创建文件 symlink 跳过、0 失败。
- 使用同一个隔离 Electron build 和 1,000 个合成任务，两次各采 30 个完整 bridge 往返：任务页 bridge P95 均为 2.5ms；Main/Core publicationTasks.page P95 分别为 3.5/2.5ms 与 3.0/2.2ms。两份报告同采样口径 18/18 比较通过。
- 与旧 Electron 报告比较时，baseline 因缺少 Core tick 遥测与任务页 30 样本声明而标记 baselineComparable=false；任务页及汇总 RPC 使用绝对门槛 bootstrap，其他 9 项可比指标通过。未把跨口径的任务页数值强行配对。
- 报告位于 ../rainfall-studio-build/performance-core-tick-20261202/electron-task-page-sampling.json、electron-task-page-sampling-repeat.json，比较结果位于 comparison-repeat.json 与 comparison-task-page-profile.json。Desktop build 沿用已成功的隔离构建；本轮只改 benchmark/comparator/test 脚本。

## 影响、保护和未验证事项

没有修改客户端运行时代码、SQLite schema、正式作品库、配置或账号数据。Electron 使用临时 synthetic dataRoot；原生窗口保持隐藏。隐藏窗口导航/点击测量约 3 秒，受 Electron frame throttling 影响，仅为诊断值，不能用来评价用户可见页面速度。新采样减少比较器的小样本噪声，但不能替代可视 Browser/desktop journey。GitHub Actions、正式 dataRoot 与可视双端验收尚未完成。

## 回退

删除 Electron benchmark 中 publicationTasksPageWarmSamples、bridge 样本采集与预算，并删除比较器中对应 bridge 指标、采样构成兼容逻辑及新增测试即可。无需数据库迁移、数据恢复或用户操作；隔离报告留在构建目录。
