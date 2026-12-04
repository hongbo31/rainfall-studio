# 腾讯准备步骤与专辑读取性能（2026-12-03）

## 改动

准备步骤领取和成功回执原先在单一 Core 写队列中校验原录音、封面和衍生 WAV。隔离用例暂停哈希时，同期 Core 请求等待超过 3 秒。已有专辑追加还会反复读取整个计划中心和专辑历史。

- `src/core/index.ts`、`src/core/tme-ai-prepare-integration.ts` 和 `src/core/tme-ai-prepare.ts` 将领取和成功回执的文件校验移至后台。最终事务仍核对任务修订、账号、专辑授权、停止状态、文件身份和操作回执。重复回执返回当前任务，未知结果保留可核对状态。
- `src/core/tme-ai-scope.ts` 和 `src/core/plan-albums.ts` 按任务和执行查找绑定及追加授权。核验后的材料指纹随同一次检查进入授权摘要，避免重读文件。
- `src/core/plan-albums-integration.ts` 按记录 ID 读取当前计划、执行和作品，追加准备和激活只同步当前作品。回执仍可按原专辑绑定核对。
- `src/core/plan-center-publication.ts` 和 `src/core/database.ts` 按执行取追加操作，按计划、账号和专辑选择取创建操作，按 ID 取历史绑定。原索引和记录格式兼容。
- `.github/workflows/performance-regression.yml` 在隔离目录运行专辑集成回归。领取期间停止及授权校验与性能测试使用同一门禁。

## 验证

无窗口 Electron 使用隔离库及 44 MiB 合成 WAV，前一轮和候选各五次。下表为中位数。

| 操作 | 本身耗时 | 同期计划中心查询 | 同期发布任务查询 |
| --- | ---: | ---: | ---: |
| 准备步骤领取 | 110.76→63.02ms | 94.51→1.08ms | 94.72→1.27ms |
| 成功回执写入 | 57.81→56.89ms | 42.56→1.10ms | 42.74→1.37ms |

20,000 条无关专辑操作下，创建操作查询平均 21.51→0.04ms，保留最早匹配的旧记录。定向回归验证并发仅领取一次、坏文件拒绝成功回执、旧回执幂等，以及文件损坏时仍记录未知结果。专辑集成验证追加预览及激活使用当前条目、允许正确绑定的准备领取，并在 WAV 核验期间收到停止时拒绝领取。

完整性能回归 149 项通过，1 项因主机文件符号链接策略跳过。串行任务的下一计划最多用时 2.03 秒。专辑集成 15 项、计划发布 19 项、专辑复原及写入检查 7 项、准备执行器 22 项、准备范围 11 项通过。TypeScript、隔离 Desktop 构建以及新增门禁的本地执行均通过。

无头 Chromium 与隐藏窗口 Electron 的 10 倍合成负载均达到绝对预算。浏览器计划中心、任务中心就绪 P95 分别为 88.6ms、102.4ms，Electron 加载 30,000 条合成发布回执时相应 P95 为 388.6ms、351.4ms，Core 请求 P95 为 17.5ms。

报告位于 `../rainfall-studio-build/performance-governance-tme-steps`，含 `claim-red.log`、`targeted-final.log`、`local-ci-album.log`、`performance.log`、`browser-10x.json`、`ipc-journey-10x.json` 和 `electron-median.json`。

## 边界与回退

浏览器预览和 Windows 客户端走同一 Core 路径。本轮使用合成作品，正式库、已安装客户端的可视验收和 GitHub Actions 仍待验证。当前 Windows 用户正式桌面指针缺失。专辑准备、授权确认和专辑操作领取仍通过同步入口计算材料指纹。专辑追加预览的隔离复现中，将同步 WAV 打开延迟 250ms，Core 同期事件循环延迟为 268ms，见 `album-preview-next.log`。

回退时将准备领取和回执 RPC 接回原同步入口。限域查询可单独保留。专辑绑定、步骤记录、签约和发布回执格式兼容现有库。
