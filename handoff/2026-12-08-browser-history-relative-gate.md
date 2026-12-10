# 浏览器发布历史相对性能门禁

2026-12-08。上轮 Browser HTTP 首次发布历史读取已设 2,000 毫秒绝对预算，但低于该值的跨版本退化仍可能漏过。Windows IPC 已有基线对照，浏览器需要同规模对照。

新增 `scripts/performance/compare-browser-http-history.mjs`，仅接受本地认证 HTTP、离线 Core 子进程、十倍 10,000 计划/任务、30,000 条历史及 50 条页长的报告。候选必须通过现有绝对门禁；相对门槛为基线 ×1.25 +50 毫秒。额外 50 毫秒用于同机冷文件缓存和浏览器进程启动后的抖动，未改变 2,000 毫秒绝对预算。基线若只因旧预算失败但有有效冷读报告，仍允许提供对照值；缺失或规模不符则失败。

`.github/workflows/performance-regression.yml` 在构建隔离基线和候选 Desktop 后，按相同最小 Browser 夹具各运行一次，再执行比较器。新增三项门禁测试，覆盖正常改善、绝对预算内的相对退化、夹具不匹配及候选失败。`scripts/performance/README.md` 记录了该规则。两端仍共用 `src/core/publication-history.ts`，本轮没有修改用户数据格式或客户端业务流程。

本机沿工作流顺序用旧构建和候选构建各跑一次最小十倍 Browser 旅程，结果 658.4/632.3 毫秒，比较上限 873 毫秒，比较通过；两份旅程报告均通过所有绝对检查。报告、日志位于源码同级 `rainfall-studio-build/performance-browser-history-comparison-20261208/`。比较器测试 3/3，PowerShell 工作流片段解析 0 错，选定文件 diff 检查无错误。使用临时离线数据库和隐藏浏览器，未读取正式作品库。GitHub 托管 Windows workflow、真实数据根与可见客户端尚未验收。

回退时移除工作流中的 Browser 历史配对步骤及比较器、测试和 README 说明；上轮绝对 Browser 门禁仍可独立运行。无需数据库或用户文件迁移。
