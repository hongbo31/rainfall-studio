# 番茄发布历史映射释放 Core 事件循环（2026-12-08）

## 原因与改动

十倍合成库第一次读取 30,000 条跨平台回执时，番茄文件回执映射曾连续占用 Core 事件循环约 155 毫秒。`src/core/publication-history.ts` 现在每处理 64 条检查一次；本时间片累计达到 8 毫秒后等待一次 `setImmediate`，让待处理的计划、任务查询有机会运行。保持上传回执的原始顺序、作品 ID 合并、筛选及每页 50 条语义。`fanqie-files-map` 仍记录纯映射工作时间，新增 `fanqie-files-map-yield` 记录让出等待时间和次数，避免把让出时间误计为文件读取。

`tests/performance/publication-history-fanqie-filesystem.test.mjs` 在 3,000 条隔离番茄回执上验证总数、页长以及映射期间实际发生让出。浏览器和 Windows 客户端共用 Core 代码，无数据迁移。

## 验证

- 发布历史定向 19/19、`node node_modules/typescript/bin/tsc --noEmit`、隔离 Desktop build 通过。
- 隐藏 Windows Electron 十倍旅程两次通过，首次 Core 发布历史读取分别为 1,352.57 和 662.46 毫秒；第二次映射纯工作时间 152.9 毫秒，让出等待累计 6.5 毫秒。旧构建同一轮顺序测得 1,425.97 毫秒，先前报告测得 609.21 毫秒；文件缓存和机器状态差异很大，不能用这些数字断言总耗时提速或退化。报告：`../rainfall-studio-build/performance-history-yield-20261208/electron-10x.json`、`electron-old-paired.json`、`electron-new-paired.json`。
- 无头 Browser HTTP 十倍旅程通过；计划/任务首次页面加载 390.4/348.9 毫秒，发布历史冷读 676 毫秒，低于 2,000 毫秒预算。报告：同目录 `browser-10x.json`。

## 范围、后续与回退

本轮只使用隔离合成库；没有读取或修改正式作品、账号、配置、数据根或桌面入口，也未启动可见窗口。当前用户的 `verified-desktop.json` 缺失，真实数据根和可视双端仍待验；GitHub 托管性能工作流未运行。腾讯/汽水发布历史的同步 SQL/映射阶段也需继续分段测量，不能只凭本轮番茄改善推断全平台响应已经达标。

上轮完整性能套件的 321 项在本轮生产代码修改前通过；本轮修改后运行了发布历史 19 项及双端十倍旅程，没有再运行完整 321 项套件。

回退本轮 `src/core/publication-history.ts` 中的时间片检查与 `fanqie-files-map-yield` 指标，以及对应测试断言即可；不需要迁移或回滚数据库。
