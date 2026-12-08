# AI 作词文本 API 超时统计与修复方案

2026-12-03，北京时间 11:09。范围为只读核查实际浏览器入口默认数据根 `E:/WYX/wyx/rainfall-studio-browser-dev/data`、当前 E 源码和现有阶段诊断。不读取 API Key、歌词或完整请求，不重发未知任务。

## 统计口径与事实

- `%LOCALAPPDATA%/RainfallStudioLauncher/verified-desktop.json` 不存在；`Start-Rainfall-Browser.ps1` 在没有 `RAINFALL_WEB_DATA_ROOT` 环境覆盖时回退到上述浏览器数据根。该生产 SQLite 当时有 504 个 `lyricJobs`，均为 DeepSeek 配置。数字是作词任务数，不是 HTTP 调用数，也不代表其他用户的设备。
- 其中 1 个最终状态为 `unknown / TEXT_HTTP_TIMEOUT_AFTER_DISPATCH`；3 个较早任务为 `unknown / TEXT_OUTCOME_UNKNOWN`，旧码不能断定均为超时；另有 2 个 `TEXT_PROCESS_INTERRUPTED`，与请求超时分开。自 2026-11-28 00:00 UTC 起的 256 个任务中，这 1 个明确超时与 3 个旧版未知均处于 `score` 阶段。不能用 1/504 当作每次 API 请求失败率，因一首歌可经过多次生成、评分和改写。
- 明确超时任务于 2026-12-03 02:50:47 UTC，即北京时间 10:50:47 创建，计划作词阶段约在 02:51:56 UTC 更新为 `unknown`。该次处于 `score`，有 4 个版本，当前申请最大输出 2048 token；`textIssue` 没有 HTTP 状态、finish reason 或服务商 request ID。阶段创建到最终未知约 68.9 秒，包含此前多次文本调用，不能视为最后一次 HTTP 调用时长。
- 当天诊断文件可用的 `lyric-provider-phase` 样本覆盖 00:47:41–01:23:37 UTC，即北京时间 08:47–09:23，早于 10:50 的超时。该区间有 31 次生成、84 次改写、98 次评分的完整响应，未记录 `unconfirmed`。已收到完整评分响应的本地耗时 P50 6.25 秒、P95 11.4 秒、最大 14.8 秒；此分布只代表该时段已完成请求。诊断文件按容量和七天期限轮换，无法反推出目标请求的 DNS、TLS、首包或服务端处理耗时。

## 已确认的机制与未确认的根因

`src/core/workflow/yourmusic.ts` 对 DeepSeek 与方舟文本 POST 使用同一个 30 秒总时限，计时从公网解析/TLS 建连前开始，经过派发许可检查、请求写入和非流式响应体完整接收。`src/core/workflow/provider-text.ts` 在 `req.end(body)` 前收到 `onDispatch` 后，即将后续超时记为 `TEXT_HTTP_TIMEOUT_AFTER_DISPATCH`；这个本地边界并不证明服务商收到完整请求。`src/core/lyric-writing.ts` 把这种无可核验回执的结果保留为 `unknown`，不自动重发，防止重复生成和扣费。

因此可以确认：30 秒总预算会被发送前连接过程占用，也会截断超过剩余时间的模型响应，是此类未知状态的可复现设计风险。对 10:50 这一笔，现有证据不能区分代理/网络抖动、服务商处理慢、响应中断或本地总时限用尽时服务商仍在处理；也无法确认其是否计费。最近 500 首歌名的名单只进入 `generate` 请求，本次是 `score`，不能把这次超时直接归因于标题名单增长。

## 建议实施顺序

1. **先补可关联的脱敏时序。** 在一笔文本 operation 下持久化排队、DNS/TLS 完成、派发闸门、请求写入结束、收到响应头、响应体结束、失败类别和单调时钟耗时；不记录 Key、歌词、提示词、原始 URL 查询参数。把时序与任务中心当前阶段关联。诊断文件七天清理，作词 operation 保留必要的结果证据。明确区分“请求开始写入”和“供应商返回 request ID”。
2. **拆分时限并做有界放宽。** DNS/TLS/派发检查使用独立短预算；发送后等待完整文本响应按阶段和服务商配置更合理的上限，候选先设评分 90 秒、生成及改写 120 秒，并用真实成功 P95/P99 与超时比例校准。保留工作区切换、停止与总费用限制。不要仅靠网络连上就宣布请求成功。两条并发作词槽在长等待时仍需展示实际状态。
3. **按证据恢复。** 有完整 HTTP 响应和可验证用量的按现有流程入库；确定未发送可安全重新领取；写入已开始但没有完整服务商回执的保持 `unknown`，展示本地操作号、最后已知阶段、耗时及原任务核对入口。只有服务商提供可靠的原请求查询能力并验证对应关系后，才考虑自动对账；不能对未知请求自动重发。
4. **验证门禁。** 离线故障注入覆盖 DNS/TLS 在发送前耗尽、请求体写入前中断、写入后无响应、响应头后截断、慢但成功的 30–120 秒模型回复、停止/工作区切换、双端任务展示、并发槽释放和无二次 POST。真实账号先只读观察新版脱敏时序和失败率，再决定最终阈值。

## 影响与状态

预计涉及 `src/core/workflow/yourmusic.ts`、`src/core/workflow/provider-text.ts`、`src/main/provider-text.ts`、`src/core/lyric-writing.ts`、任务中心阶段诊断、相应测试和手动 AI 作词提示。共用 HTTP 传输也服务图像和音乐，时限必须限定文本请求用途，不能全局改成 120 秒。浏览器和 Windows 客户端共用 Core/Main 代码，均需后台集成与后续原生验收。

初次排查阶段只做统计与方案，未修改执行代码、配置、数据库或客户端，未调用真实收费 API。保留当前未知任务及其材料，不能用重试验证原请求是否已被服务商受理。后续实施记录见下节。

## 实施结果（2026-12-03）

已在实际 E 盘源码实施文本专用传输策略。`src/core/workflow/yourmusic.ts` 只对官方 DeepSeek/方舟的文本 `chat/completions` POST 启用两段时限：连接和派发检查 10 秒；本地开始发送后评分 90 秒，生成/改写 120 秒。原有图像、音频及其他 HTTP 路径保持原时限。发送前超时映射为确定未发送；开始发送后即使只收到部分响应，也保持结果未知，不自动补发。

`src/core/workflow/provider-text.ts` 保存最后一个脱敏传输阶段及单调耗时；`src/main/provider-text.ts` 将排队、领取、连接完成、派发核准、写入完成、响应头、完整响应或失败阶段与同一操作号写入七天诊断日志。`src/main/performance-telemetry.ts` 只接收固定阶段名及 UUID 操作号，过滤正文和密钥。`src/shared/provider-text.ts`、`src/shared/lyric-writing.ts`、`src/core/lyric-writing.ts` 将异常时序兼容地写入作词记录。`src/renderer/components/PlanLyricReview.tsx`、`src/renderer/pages/PlanCenter.tsx` 和 `src/renderer/pages/LyricWriting.tsx` 在计划/任务及手动作词异常详情显示最后网络阶段、耗时与本地操作号；纯音乐异常也可查看该诊断。旧记录缺少字段时照常显示旧信息。

离线验证：TypeScript 检查通过；`tests/ark-cover-dns.test.mjs` 覆盖预发送超时无 POST、旧 30 秒界限外的慢回复、评分 90 秒与生成/改写 120 秒策略、响应头后超时仍仅 1 次 POST；`tests/performance/main-performance-telemetry.test.mjs` 覆盖脱敏与操作号；`tests/lyric-writing.test.mjs` 定向覆盖未知结果不自动恢复、发送后不重发、DNS 发送前重试和操作关联；`tests/lyric-writing-ui.test.mjs` 3 项通过。测试同学独立只读复核时确认并发、工作区切换、旧记录与请求安全边界。`Start-Rainfall-Browser.ps1 -BuildOnly` 后台构建通过，未打开可见浏览器或客户端。完整 `tests/lyric-writing.test.mjs` 尚有 9 项旧失败；未改动的 C 隔离工作树也有同名 9 项失败，属于已有基线，未纳入本轮修复。真实模型响应时延、其他用户设备和可见 Windows 原生操作未验收，待新版使用后根据七天脱敏诊断校准 90/120 秒阈值。

回退时只撤销上述文本用途分层时限和新增诊断字段/界面；保留原结果未知记录，不批量改写任务或重试已发送请求。此次未修改生产 SQLite、账号配置、正式作品、桌面入口或已安装客户端。浏览器与 Windows 安装版共用 Core/Main/Renderer 源码；本轮仅完成后台编译与浏览器构建，现有安装包需另行发布才能获得修复。
