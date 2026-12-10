# 腾讯与汽水发布历史释放 Core 事件循环（2026-12-08）

## 原因与改动

十倍合成库首次跨平台发布历史读取中，腾讯回执读取、校验与映射连续占用 Core 约 122 毫秒，随后汽水阶段约 81 毫秒。`src/core/publication-history.ts` 现在在这些同步阶段间和大批量回执映射中按 8 毫秒工作时间预算调用 `setImmediate`，每 64 条检查一次。新增各平台 `.yield` 阶段耗时与次数。原来源顺序、合并键、历史过滤及 50 条分页不变；长耗时的单次 SQLite 读取本身仍为同步操作。

新增 `tests/performance/publication-history-core-yield.test.mjs`，以 2,000 条腾讯回执及 2,000 条汽水已提交作业检查结果总数、50 条首页，并确认查询结束前另一个事件循环任务可以执行。模拟 12 毫秒同步索引读取让测试不依赖机器速度。初版纯内存汽水夹具在快机器上不足 8 毫秒，测试曾因错误要求必定让出而失败；修订夹具后定向用例全部通过。

## 验证

- 发布历史定向 21/21、`node node_modules/typescript/bin/tsc --noEmit`、隔离 Desktop build 通过。
- 隐藏 Electron 十倍旅程通过：首次发布历史 Core 581.77 毫秒、IPC 583.2 毫秒；汽水 `.yield` 累计 6.2 毫秒。腾讯让出时间低于 Studio 的 5 毫秒日志阈值，合成专项仍验证了实际让出。报告：`../rainfall-studio-build/performance-history-yield-tencent-qishui-20261208/electron-10x.json`。
- 无头 Browser HTTP 十倍旅程通过：发布历史冷读 653.1 毫秒，计划/任务中心首次加载 437.2/349.3 毫秒。报告：同目录 `browser-10x.json`。
- 完整 Core/Renderer/性能回归：323 项中 322 通过、0 失败、1 项因本机文件 symlink 策略跳过，耗时约 427 秒。记录在同目录 `full-performance-suite.log`。

## 范围、未验与回退

只用了隔离合成库，未读取或改动正式作品、账号、配置、数据根、在用桌面包，也未启动可见窗口。当前用户的 `verified-desktop.json` 仍缺失；正式库、可视双端和 GitHub 托管 CI 尚未验收。让出事件循环可改善其他 Core 请求的排队机会，不能从这两次冷读样本证明总耗时稳定下降；如果单次同步 SQLite 读取过长，仍需继续改造数据读取。

回退本轮 `src/core/publication-history.ts` 的 `createYieldBudget` 和腾讯/汽水调用点，移除新专项测试即可；无数据库迁移。
