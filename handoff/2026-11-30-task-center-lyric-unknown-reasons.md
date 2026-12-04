# 任务中心 AI 作词“请求可能已发送”原因交接

日期：2026-11-30（北京时间）

## 现象与范围

任务中心“谱乐每日任务”的“智谱AI_国风技法版”执行中，AI 作词阶段显示“请求可能已发送 · 请核对原供应商任务”。本轮只检查源码、改进可确定的错误归因与状态提示；没有重发作词请求、调用文本 API 或访问正式运行库。

## 原因分析

- `src/core/workflow/provider-text.ts` 在 HTTP 派发后发生异常时会将作词结果保存为 `unknown`。这是合理的防重发保护：DeepSeek/豆包这里使用同步 Chat Completions 请求，本地代码没有可按原请求查询状态的统一接口；网络断线或超时后无法证明供应商未受理，也无法证明未计费。
- 但异常处理此前把派发后的所有错误都压成 `TEXT_OUTCOME_UNKNOWN`。HTTP 超时、TCP 连接重置、响应中断因此显示同一句通用提示，未留下源码已知的失败类别。
- 如果应用在派发处理中断，`LyricWritingService` 会恢复为 `TEXT_PROCESS_INTERRUPTED`，同样需要核对原请求，不能安全自动重试。
- `TEXT_USAGE_UNKNOWN` 是另一类情形：供应商响应存在，但用量无法核算；任务中心已有单独的用量待核对提示。

当前 verified desktop 指针 `%LOCALAPPDATA%/RainfallStudioLauncher/verified-desktop.json` 缺失，且用户未附这次运行的脱敏执行日志。因此不能断定这一次具体是超时、断线、进程中断还是其他情况；计划标题“智谱AI”也不能替代本次任务的文本模型配置证据。

## 修改内容

- `src/core/workflow/provider-text.ts`：只对已开始派发后的异常保留安全的稳定原因码：超时、连接重置、响应不完整、一般请求失败。错误消息、凭据、请求正文和歌词内容均不记录；未派发错误仍按 confirmed-unsent 处理。
- `src/renderer/plan-execution-labels.ts`：任务中心按上述原因展示具体提示，并明确供应商是否受理仍需核对；进程中断也显示单独说明。保留未知状态和禁止自动重发语义。
- `handoff/PROJECT-HANDOFF.md`：同步本轮原因、影响、限制和入口。

## 验证与限制

- 未新增或运行测试（本轮用户未要求测试）。
- `git -c core.whitespace=cr-at-eol diff --check` 通过（仅有仓库 CRLF 转换提示）。
- `node node_modules/typescript/bin/tsc --noEmit` 未通过：12 条既有诊断，涉及 `directory-run.ts`、`native-upload.ts`、`remote-assist-server.ts`、`suno-cn-browser-page.ts`、`RemoteAssistConnection.tsx`，以及 `plan-execution-labels.ts` 中 5 个原有重复下载目录 reason 键；这些重复键在 `HEAD` 中已存在。本轮 `provider-text.ts` 没有类型诊断，本轮新增 reason 键没有引入重复键。
- 未确认“智谱AI_国风技法版”本次实际文本 API/阶段错误；未读取生产数据库、运行记录、账号配置或凭据。
- 未构建、启动可见客户端、更新桌面快捷方式或进行 Windows 原生验收。该修复目前只在源码中。
- 既有设计稿 `docs/superpowers/specs/2026-11-29-task-center-lyric-execution-logs-design.md` 提出的完整阶段时间线（排队、派发、响应与心跳）仍待后续独立实现；本轮仅解决已知传输错误被归并的问题。

## 后续与回退

- 如需归属当前这一次 unknown，请先恢复有效的 verified desktop 指针，或导出只包含运行 ID、阶段、错误码、时间、HTTP 状态、模型、用量和收据是否存在的脱敏日志；不要重发原请求。
- 回退时只还原 `src/core/workflow/provider-text.ts` 的原因映射、`src/renderer/plan-execution-labels.ts` 中本轮状态文案以及本交接条目；保留其他工作区改动和正式数据。
