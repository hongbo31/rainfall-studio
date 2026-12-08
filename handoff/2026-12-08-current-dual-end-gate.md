# 当前构建计划任务与双端性能门禁（2026-12-08）

## 原因和范围

账号隐藏页轮询改动后，重新用当前源码构建的隔离桌面产物核对计划/任务业务门禁与十倍双端性能，避免只依赖改动前的报告。测试根目录为源码同级 `../rainfall-studio-build/performance-account-hidden-poll-20261208/` 与 `../rainfall-studio-build/performance-plan-task-gates-20261208/`；全部使用合成数据和独立临时目录，未读取正式库或账号。

## 验证

- 按 Windows 性能工作流的计划任务相关步骤分别运行作品详情、作品分析、任务服务、任务选择器 UI、计划历史 UI、计划工作流 UI，共 113 项，113 通过、0 失败。各组日志在 `performance-plan-task-gates-20261208/*.log`。
- 当前 Desktop Main/preload/Core/Renderer 隔离构建通过。10 倍 Browser HTTP 和隐藏 Electron 绝对门禁均通过：各 10,000 个计划/任务、30,000 条发布回执，包含任务启停、选择器、历史、状态筛选、材料和音频导出等只读或受隔离权限约束的操作。候选报告分别为 `browser-http-10x.json` 与 `electron-10x-unique.json`。
- 使用账号轮询改动前的同源隔离构建按相同 10 倍参数重跑对照。Browser 冷发布历史 713.6→720.2ms，限值 942ms；隐藏 Electron 35/35 项相对比较通过，其中计划列表 P95 387.8→382.7ms、任务列表 353.2→347.7ms、冷发布历史 889.7→832.6ms。对照文件为 `prior-browser-http-10x.json`、`browser-history-comparison.json`、`prior-electron-10x-unique.json`、`electron-10x-unique-comparison.json`。
- 这些数字来自同一 Windows 主机上的隔离构建与隐藏窗口；单轮样本不足以宣称稳定可见体验提速。`verified-desktop.json` 仍不存在，因此正式数据根、可见客户端和桌面入口未操作。托管 GitHub Actions 未运行。

## 影响与后续

本轮只新增门禁证据和交接文档，未进一步修改生产代码。发布前仍须在当前交付指针确定的 dataRoot 上做只读规模与后台索引影响核对，并完成可见双端和托管 CI 验收。若这些报告不再代表当前源码，删除本轮隔离报告并以同口径重新构建测量；不得用旧报告替代正式验收。
