# DOT 出站与收件回归门禁

2026-12-08。原 Windows 性能工作流包含计划、任务和作品收件箱的双端合成旅程，未运行 DOT 出站导出的磁盘挂起检查。该路径上一轮移出 Core 写入队列，需要持续检查。

`.github/workflows/performance-regression.yml` 在已有隔离目录的集成步骤加入 PlanDot 工作流脚本，以及 DOT 存储、接收、桥接、合约、纯歌词和 Windows 卷规则的 Node 测试。DOT 测试内包含实际 Core 启动和导出期间的任务、计划读取。隔离目录还复制 `docs/integrations` 中的示例夹具。测试临时目录放在源码同级构建目录。

本机复现该隔离布局，PlanDot 36/36、DOT 相关 66/66 通过。首次复现发现隔离目录缺少示例夹具，补齐后重跑通过。PowerShell 工作流片段解析通过。日志为源码同级 `rainfall-studio-build/performance-dot-ci-replay-plan-dot.log` 和 `performance-dot-ci-replay-matrix-fixed.log`。

当前工作区修改尚未发布到 GitHub，托管 Windows CI 的执行结果待验。正式工作库、可见客户端验收仍按总性能方案推进。回退时从工作流中撤去本轮 DOT 检查及示例夹具复制，不涉及作品库或业务数据。
