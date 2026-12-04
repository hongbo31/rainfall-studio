# 旧版计划发布校验与轮询（2026-12-03）

## 改动

旧版计划的定时调度重复读取 WAV 和封面，专辑发布入队也会在 SQLite 事务内读取并归档文件。番茄后台每轮轮询会再次触发同步并扫描完整任务历史。隔离测试在暂停旧版 WAV 校验后复现了 Core 请求无法在 3 秒内返回。

- `src/core/plan-material-file-view.ts` 将旧计划的自动材料核验放到有界后台队列，按资产记录及文件身份复用已验证的结果。文件校验完成后唤醒对应计划，同时保留定时补查。改动、替换或损坏材料会重新核验。
- `src/core/plan-center-publication.ts` 和 `src/core/simple-publication.ts` 同步保存前再次核对计划、作品、账号映射和文件范围。旧专辑发布首次归档在后台完成，已有任务解除阻塞只核验材料。已停止计划停止新的登记，已发送和待核对记录按原状态复核。
- `src/core/plan-center-assets.ts`、`src/core/plan-center/index.ts`、`src/core/plan-center-integration.ts` 跳过内容相同的材料写入，并保留音频版本验证。停止动作同步处理当前计划的既有本地任务。
- `src/core/plan-fanqie.ts`、`src/core/database.ts`、`src/core/index.ts`、`src/core/plan-workflow-publication.ts` 与 `src/main/fanqie/plan-publisher.ts` 分离诊断全量读取和调度轮询。轮询只读取待处理的记录、同批成员和必要的前序批次，等待签约的回执仍可正常核对。面向调度的批次与计划详情按 ID 读取。
- `tests/performance/fanqie-download-worker.test.mjs`、`tests/core-performance.test.mjs` 覆盖停止、成功登记、未变化文件的重复轮询、同尺寸损坏的拒绝领取，以及 10,000 条历史下的批次边界。

## 测量

Windows Electron utility process 使用 44 MiB 合成 WAV，在后台轮询旧专辑发布计划。每侧三次，下表为各次峰值的中位数。入队包括约 1 秒启动扫描。完成后继续采样 3.25 秒并覆盖多个调度周期。

| 指标 | 上轮实现 | 本轮实现 |
| --- | ---: | ---: |
| 首次入队时计划中心查询 | 234.01ms | 13.68ms |
| 入队后轮询的计划中心查询 | 118.53ms | 4.09ms |
| 入队后轮询的任务中心查询 | 118.59ms | 4.18ms |
| 旧专辑发布首次入队 | 1216.07ms | 1078.07ms |

首次尝试需要再等一轮定时调度，合成首次入队约 2.06 秒；随后改为材料就绪时唤醒对应计划。10,000 条与本次执行无关的番茄记录下，轮询十次平均 0.42ms，每次只返回四条相关记录。

最终完整性能回归 143 项通过、1 项因 Windows 文件符号链接策略跳过。任务中心计划切换覆盖完成、失败、停止和阻塞，合成最大间隔 2025.7ms。直接发布 25/25、本地计划发布 19/19、专辑集成 14/14，TypeScript 和隔离 Desktop 构建通过。扩展工作流 43 项通过、22 项失败，失败项与上轮基线一致。

日志与测量在 `../rainfall-studio-build/performance-governance-legacy-publication`，包括 `baseline.log`、`performance-verified.log`、`electron-final-*.json` 和 `build-verified.log`。正式发布、签约确认、真实素材和账号数据均未用于测试。

## 验证边界与回退

浏览器预览和 Windows 客户端共用此次验证的 Core，窗口交互、真实库、正式安装包及 GitHub Actions 待验收。当前 Windows 用户目录未找到已验收桌面指针。正式发布领取与确认仍重新读取原始文件。本轮已用隔离用例复现番茄 `claimBatch` 同步哈希超过 3 秒时阻塞 Core 请求，证据见 `explicit-claim-before.log`。

回退可恢复 `tickPlanCenter` 对旧发布、番茄和本地材料的原同步入口，并让番茄 Main 轮询复用原 `list` 入参。旧任务、授权证据、作品和回执格式兼容，新增索引可保留。
