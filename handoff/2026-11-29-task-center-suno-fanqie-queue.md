# 任务中心苏诺状态与番茄排队排查

日期：2026-11-29（北京时间）

## 用户现象

“苏诺之音每日任务”中出现：同账号同名歌曲待核对、提交音乐生成结果未知、苏诺网页操作中断、AI 作词请求可能已发送，以及番茄音乐上传显示排队中。用户要求确认原因，避免番茄任务受到其他账号影响。

## 可由源码确认的原因

1. **同账号同名歌曲待核对**：`src/core/plan-pule.ts` 的 `assertNoPendingBrowserSong()` 会查找同一浏览器账号、同一 provider 下的未核对 `music_submit`。如果旧 attempt 标题未知，或标题规范化后与当前歌曲相同，就阻止新提交，避免重复请求。当前苏诺路线没有读取官网历史列表、按旧 attempt 基线恢复回执的自动核对器；该拦截必须保留，直到有旧请求回执。
2. **请求可能已发送**：`src/main/plan-pule.ts` 在苏诺提交授权边界后将请求标记为可能已付费。后续无法验证作品对、进程中断或网页异常时保存 `unknown`；这是防止重复生成/计费的保护。
3. **苏诺网页操作中断**：主进程把未细分的页面异常映射为 `SUNO_CN_BROWSER_INTERRUPTED`。只有相应 attempt、截图和网页 trace 才能判断中断在表单、提交、作品列表读回还是 WAV 准备。源码不能仅凭这个标签确定本次异常节点。
4. **AI 作词请求可能已发送**：作词服务将进程中断或响应丢失持久化为 `TEXT_PROCESS_INTERRUPTED` / `TEXT_OUTCOME_UNKNOWN`。计划工作流读取原 job 状态，不会再次调用模型；当前集成没有通用 provider 回执查询。自动重试有重复请求或扣费风险。
5. **番茄显示排队中**：`src/core/publication-tasks.ts` 的 `advance()` 以关联计划顺序推进；只有已关联的前序计划完成后，才会启动下一计划。`src/core/publication-task-integration.ts` 对尚未关联的后续计划投影 `queued`。因此该状态表示任务计划队列尚未轮到它，不能仅凭 UI 标签归因为番茄浏览器被另一个账号锁住。

## 修改

- `src/main/fanqie/plan-publisher.ts`：用短时扫描锁拉取待办，再按 `accountId` 启动互相独立的 worker。同一账号内仍按批次和作品顺序串行；跨账号的慢上传不会占住全局 pump，其他账号下一次扫描可立即开始。
- `src/main/fanqie/plan-directory-publisher.ts`：目录发布改为同样的 per-account worker；每个账号队列内串行，其他账号可并行。清理重试也检查并持有对应账号锁。
- `handoff/PROJECT-HANDOFF.md`：记录本轮原因、影响、验证限制和后续入口。

这修复的是**发布器调度层**的跨账号阻塞；没有改变任务中心按计划顺序执行的编排语义。因此若番茄计划仍显示“排队中”，要先看前序计划是否处于 running、waiting、blocked 或 unknown；它可能还未进入番茄发布器。

## 验证与限制

- 未运行测试（本轮没有用户要求测试）。`node node_modules/typescript/bin/tsc --noEmit` 未报告两个修改过的发布器文件错误，但全仓检查仍被 `directory-run.ts`、`native-upload.ts`、`suno-cn-browser-page.ts`、`plan-execution-labels.ts` 的既有诊断，以及 `reflect-metadata`、`@peculiar/x509`、`qrcode-generator` 缺失依赖阻断。
- `git -c core.whitespace=cr-at-eol diff --check` 通过。
- 当前 `%LOCALAPPDATA%/RainfallStudioLauncher/verified-desktop.json` 缺失。依照交付约定，未从旧 handoff 路径猜测或读取正式数据库、浏览器配置、运行日志；没有修改/重跑用户的 unknown attempt。
- 没有构建、可见启动、桌面入口更新或 Windows 原生验收。修改仅在源码中，正在使用的桌面版本未更新。
- 未取得这五项对应的 `runId/itemId/attemptId` 和阶段记录，所以无法核实旧回执是否存在、网页实际中断点、具体是哪条计划阻塞番茄上传，也无法直接恢复具体执行状态。

## 后续与回退

- 恢复权威桌面指针后，只读核对对应计划任务的父任务 `detail/logs`、关联子 run、stage attempt 的状态/原因/更新时间和苏诺 trace；不重发 unknown 请求。
- 如要改变“一个任务中的计划顺序执行”策略，需先明确允许同时运行的计划范围和相同账号的并发上限；本轮没有扩大生成任务并发。
- 回退仅还原 `src/main/fanqie/plan-publisher.ts`、`src/main/fanqie/plan-directory-publisher.ts` 到本轮前版本，并移除此交接文件及 `PROJECT-HANDOFF.md` 的本轮段落；不触碰其他工作区改动或正式数据。
