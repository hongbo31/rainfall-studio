# DOT 出站导出释放 Core 写入队列

2026-12-08。实际 Core 隔离测试此前测到 `planCenter.exportDotRequests` 在写入队列内执行 286.79 毫秒。导出清单和桥接投递文件采用同步创建、刷盘和移动，文件系统等待会拖住其他 Core 操作。

本轮为 Windows 客户端和浏览器共用的 Core RPC 添加异步导出路径。请求同步与桥接代次预留、状态保存进入短写入检查点；本地清单和桥接文件异步校验、刷盘和原子发布。每次检查点核对工作区，恢复后的旧请求不能继续提交状态。保留原同步函数供既有脚本与直接调用使用。

涉及 `src/core/index.ts`、`src/core/plan-center-dot.ts`、`src/core/inbox/plan-dot-bridge.ts` 和 `tests/dot-delivery-lyrics.test.mjs`。新版磁盘刷盘被故意挂起时，实际 Core 的任务查询和计划状态在 1.8 毫秒内返回。旧版 PlanDot 工作流 36 项和 DOT 收件箱 17 项通过。TypeScript 检查及 Desktop 构建通过。十倍合成库的隐藏 Windows IPC 与本地 Browser HTTP 整体性能门禁均通过，作品收件箱场景最慢请求分别为 35.2 和 37 毫秒。单个导出 RPC 总耗时仍包括磁盘刷盘，测试中约 294 毫秒；该耗时已离开 Core 写入队列。

证据在源码同级 `rainfall-studio-build/performance-inbox-receipts-20261208/`，其中包括 `dot-export-targeted.log`、`dot-export-plan-dot.log`、`dot-export-runtime.log`、`dot-export-tsc.log`、`dot-export-build.log`、`dot-export-electron.json` 和 `dot-export-browser-http.json`。旧版队列占用证据在 `rainfall-studio-build/performance-governance-20261208/dot-delivery-worktree/output/dot-delivery-verification.log` 第 62 行。

本轮使用隔离数据与后台构建。当前 Windows 用户没有已验收桌面指针，正式作品库、可视双端、云盘挂载和 GitHub CI 待验收。回退时还原上述三个源码文件的出站异步分支与对应测试，既有清单格式和数据库记录无需转换。
