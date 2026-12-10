# 发布历史冷读并行与双端门禁

2026-12-08。十倍合成数据的隐藏 Windows 客户端报告中，首次 `publish.history` Core 读取约 1,498 毫秒，番茄本地上传回执文件读取占用其中较大部分。原流程顺序等待腾讯、汽水历史整理结束后才开始该文件读取。

`src/core/publication-history.ts` 现在进入读流程后立即启动番茄回执的异步读取，同时整理腾讯和汽水历史；合并结果仍按原顺序进行。番茄读取错误在合并时原样抛出。没有改变每页 50 条、过滤条件、回执归属和既有记录格式。`scripts/performance/benchmark-browser-http-journey.mjs` 新增首次 `publish.history` 的本地 HTTP 计时、30,000 条总数与 50 条页长校验、2,000 毫秒预算。Windows 性能工作流原有十倍 Browser 命令自动执行该门禁。

相同十倍离线夹具下，旧构建 `performance-inbox-receipts-20261208/desktop-dot-export` 的隐藏 Windows 客户端首次 Core 读取为 1,497.88 毫秒；当前候选构建为 609.21 毫秒，preload 桥接首次读取为 610.5 毫秒。新浏览器探针分别用旧构建和候选构建运行，首次本地 HTTP 读取为 658.3 和 627.0 毫秒，两次均通过预算且核对总数和页长。浏览器两次的差值较小，受到操作系统文件缓存和运行顺序影响，不单独作为稳定提速结论。报告位于源码同级 `rainfall-studio-build/performance-inbox-receipts-20261208/dot-export-electron.json` 及 `rainfall-studio-build/performance-history-overlap-20261208/` 下的 `electron.json`、`browser-old-history.json`、`browser-new-history.json`。三个当前候选报告均 `passed: true`、无失败项。

发布历史定向 19 项测试、TypeScript、Desktop 后台构建及 Browser 脚本语法检查通过。测试日志在 `rainfall-studio-build/performance-history-overlap-tests.log`，构建与检查日志在 `rainfall-studio-build/performance-history-overlap-20261208/`。首次运行基准时测试临时目录尚未创建，建立目录后完整复跑成功。所有夹具使用隔离数据根，没有读取、修改或清理正式作品库，也没有启动可见客户端。

当前 Windows 用户仍无 `verified-desktop.json` 已验收指针，真实库、原生可视双端和 GitHub 托管 CI 未验证。后续在正式库只读窗口测量冷启动与文件缓存差异，托管 CI 运行后核对新门禁。回退时移除 `readPublicationHistoryFresh` 提前启动与等待番茄回执的变动，并从 Browser 基准移除新增冷读探针；无需数据迁移。
