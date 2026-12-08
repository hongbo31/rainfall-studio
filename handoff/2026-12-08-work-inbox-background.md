# 作品收件箱后台扫描

旧版每轮重写已经存在的回执。在 1,000 条历史回执的隔离旧版 Windows IPC 运行中，Core 写入队列内的扫描耗时 5.14–10.33 秒，8 次计划偏好请求经 Main 返回耗时 5.15–9.15 秒。其中一次 Core 查询本身仅用 0.12 毫秒。旧版对照运行超过五分钟后终止，保留了实际 IPC 与 Core 遥测。

## 实现

- `src/core/index.ts`、`studio.ts` 和 `inbox/controller.ts` 将定时扫描移到后台。文件发现、媒体校验和刷盘异步处理。数据库读取和事务提交以短检查点进入 Core 写入队列。暂停、切换工作区和关闭使旧检查点失效；关闭等待文件收尾时释放写入队列。
- `src/core/database.ts` 按通道和行号分批读取历史回执，精确查找单个批次。扫描优先处理新来件，历史每页最多 128 条。已有回执字节一致时跳过写入，缺失或损坏时从已提交记录补写。旧版接收器保留入库、写回执、归档来件的顺序。[旧版接收器细节](2026-12-08-inbox-receipt-replay.md)
- `src/core/inbox/dot-delivery-*.ts` 将现代 DOT 入站复制、校验、回执修复和 Windows 原子不覆盖移动移出写入队列，提交前复核工作区。兼容 v1、v2 和纯歌词/封面投递。[DOT 接收器细节](2026-12-08-inbox-dot-delivery-background.md)
- 两个性能旅程与 Windows 性能工作流加入十倍数据的收件箱场景。门禁同时检查计划、任务读取 P95 不超过 250 毫秒，最大耗时不超过 500 毫秒、扫描不进入写入队列、修复缺失回执和原有文件零重写。

## 验证

同机旧版接收器微基准中，1,000 条历史每轮刷盘 1,000 次，P95 为 5,989 毫秒。候选单轮最多核对 128 条，预热后 P95 为 37.7 毫秒，刷盘为零。1,000 条历史通过八轮完成一轮核对。

最终构建在隐藏 Windows 客户端和本地浏览器各用 1,000 条历史回执测试。两个入口在各 65 次并发读取计划和任务时均观测到实际后台扫描，写入队列内的扫描数为零。Windows IPC P95 20.5 毫秒，最大 23.9 毫秒。浏览器 HTTP P95 23.2 毫秒，最大 25.8 毫秒。两端均补回缺失的回执，已存在的 999 个文件零重写。

Core、调度与恢复 52 项通过，最终构建和 TypeScript 检查通过。专门挂起文件读取时，计划保存、任务读取和精确回执查找在 17–20 毫秒内完成。暂停和关闭均通过收尾检查，取消后无旧回执发布。旧接收器兼容 17 项、回执专项 4 项、DOT 矩阵 72 项和既有 PlanDot 工作流 36 项通过。部分专项包含在前述矩阵中。最终报告与遥测位于源码同级 `rainfall-studio-build/performance-inbox-receipts-20261208/`，对应 `final-electron.json`、`final-browser-http.json`、`baseline-live-telemetry.json` 和 `shutdown-and-control.log`。

## 验收与回退

本轮使用隔离数据和后台构建。当前 Windows 用户下找不到已验收桌面指针，正式工作库、可见桌面、实际云盘挂载和 GitHub 托管 CI 待验证。回退时成组还原本轮调度与收件箱实现，保留可重建的 SQLite 索引；旧程序继续识别既有回执和目录。

已在实际 Core 隔离测试测得 `planCenter.exportDotRequests` 在写队列内执行 286.79 毫秒，队列等待 0.04 毫秒。旧 DOT 出站导出调用同步 Windows 文件移动。证据在同级 `rainfall-studio-build/performance-governance-20261208/dot-delivery-worktree/output/dot-delivery-verification.log` 第 62 行。
