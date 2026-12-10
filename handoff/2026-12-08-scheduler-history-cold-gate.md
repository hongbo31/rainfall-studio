# RF-032：真实 Core 调度历史冷态与双端门禁

## 原因与改动

原有十倍 Browser HTTP 和隐藏 Windows Electron 旅程只包含普通计划、任务和发布回执。它们没有积累生产工作流计划、已结束运行及 DOT 请求/关联历史，无法证明每秒 Core tick 在这些数据增长后仍及时执行。

- `scripts/performance/scheduler-history-gate.mjs`、两端 `benchmark-*-journey.mjs`：新增可选 `--scheduler-history`。隔离库分别写入并用 SQLite 计数核对 10,000 条已归属且已停用的生产计划、10,000 条已完成运行、10,000 条 DOT 请求和 10,000 条关联记录。记录首次与随后 30 次实际 `studio.tick` 和数据库解码行数。首次 Core 就绪至完整 tick、首次 tick 自身均限 5 秒；热态相邻 tick 限 5 秒、P95/P99 限 50/100 毫秒、解码行 P95/最大值限 200，任何 tick 错误失败。首次 tick 的大量历史对账与热态分开报告。
- `src/core/plan-center-dot.ts`：已结束关联缺封面时，候选记录改为一次 `byIds` 批量读取，仍只接受原请求身份和修订匹配的首次封面。`src/core/inbox/plan-dot-bridge.ts`：桥接请求状态使用关联 ID 集合核对，避免关联数乘以请求数的查找。
- `src/core/request-queue.ts`、`src/core/studio.ts`：仅在隔离旅程显式设置 `RAINFALL_PERF_TRACE_COLD_TICK=1` 时，记录首个 tick 入队、开始和固定阶段起止。正常客户端不产生这些额外事件；报告只保存有界、脱敏的诊断摘要。
- `.github/workflows/performance-regression.yml`：候选构建新增双端十倍历史实际 tick 门禁。浏览器与 Windows 客户端使用同一 Core 业务逻辑，单独在各自宿主执行。
- 新增 `tests/performance/scheduler-history-gate.test.mjs`、`plan-dot-cold-bulk.test.mjs`、`cold-tick-diagnostics.test.mjs`，涵盖四类记录计数、冷/热分离、超预算反例、批查、迟到封面及条件诊断。

## 验证

最初的十倍夹具把生产计划写成待迁移旧计划，首次 tick 超过 90 秒；源码定位到 `migrateLegacy()` 对每条旧计划重复查历史。常规调度门禁已将这些记录写成已归属历史，确保测量日常调度。未归属旧库迁移随后完成独立批量修复和测试，见 [迁移交接](2026-12-08-plan-center-legacy-migration-bulk.md)。

最终隔离构建：

| 宿主 | Core 就绪至首 tick | 首 tick | 30 次热态 P95/P99 | 最大间隔 | 最大热态解码行 | 结果 |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| Browser HTTP，无头 Chromium | 1,245 ms | 244.58 ms | 1.91/2.71 ms | 1,017 ms | 0 | 通过 |
| Windows Electron，隐藏窗口 | 1,257 ms | 244.81 ms | 1.36/2.17 ms | 1,015 ms | 0 | 通过 |

两端各有四类 10,000 条历史，首次数据库解码 50,005 行，tick 错误为零；Electron 可见窗口数为零。报告位于源码同级构建目录 `../rainfall-studio-build/performance-20261208-scheduler-history-final/{browser-10x,electron-10x}.json`。门禁专项 10/10、冷态诊断 2/2、DOT 冷批 2/2、原 DOT 36/36、空闲修订 3/3、TypeScript 检查通过。本轮之前本机按 Windows CI 首组逐文件跑过 75/75 个测试文件，记录见 `../rainfall-studio-build/performance-20261208-full-suite/results.json`；该整组枚举在新增三个性能测试文件之前完成，新用例分别运行。

## 未验证与后续

未读取正式作品库：当前用户的 `verified-desktop.json` 不存在。未打开可见浏览器或客户端，未更新桌面入口，也未获得托管 GitHub Actions 的候选结果。每个关联计划在 3 秒内接续由独立任务派发专项覆盖；本门禁测量 Core tick，不替代该业务验收。

未归属旧计划的首次迁移已有独立 10k 性能测试，但正式旧库尚未验收。配置了 DOT 文件桥且请求历史很大时，桥接状态仍逐请求读取运行，可在独立证据下继续批查。

## 回退

如调度历史门禁误报，可只回退两个旅程脚本的 `--scheduler-history` 分支、门禁 helper 和工作流新步骤；保留其他性能门禁。若 DOT 批查引起身份问题，只回退 `collect` 的候选查询与桥接 Set 查找，并用迟到封面、身份/修订及旧协议测试复验。所有更改只在源码与合成库中；正式数据、桌面指针及用户配置未改动。
