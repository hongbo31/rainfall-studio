# 苏诺之音 AI 作词“已确认请求未发送”交接

日期：2026-11-30（北京时间）

## 现象与范围

任务中心“苏诺之音每日任务”的“苏诺之音_藏族风格_男普通话”计划，在 AI 作词阶段显示“已确认请求未发送”。本轮只审计并修正请求派发前的错误归因与瞬时 DNS 恢复；没有重发作词请求、调用文本 API 或访问正式运行库。

## 原因分析

- `src/core/workflow/yourmusic.ts` 的 `nodeHttpsTransport` 会先校验固定服务地址并解析 DNS，再执行发送门禁；仅在 DNS、门禁通过后、写入 HTTP 请求体前调用 `onDispatch`。
- `src/core/workflow/provider-text.ts` 用 `onDispatch` 判定请求是否越过发送边界。此前所有越界前的异常都折叠成 `TEXT_REQUEST_PREPARATION_FAILED`，所以 DNS 临时故障、工作区变化、网络模式限制和安全地址拒绝无法从任务详情区分。
- `src/core/lyric-writing.ts` 收到 `confirmed_unsent` 后会清零预留费用并阻塞当前作词任务；计划节点随后记录失败。这是防止重复扣费的安全处理，但瞬时 DNS 故障原本没有恢复机会。

没有提供这次执行日志，且当前 `%LOCALAPPDATA%/RainfallStudioLauncher/verified-desktop.json` 指针缺失，因此不能断定这次实际触发的是 DNS、工作区切换、凭据读取还是其他发送前条件。计划名称本身不能证明某个模型供应商或运行配置。

## 修改内容

- `src/core/workflow/provider-text.ts`：对于可证明发生在 `onDispatch` 前的 DNS `EAI_AGAIN`，在同一次调用中等待 300ms 后最多重试一次。重试前检查工作区仍有效；如果第一次已越过发送边界、其他 DNS 错误、安全校验失败或重试仍失败，不会继续重试。
- 同文件为 DNS 暂时失败/解析失败、非公网解析结果、固定服务地址校验失败、工作区切换、离线网络限制及凭据读取失败保留稳定原因码。错误消息、凭据、请求正文和歌词内容不写入日志。
- `src/renderer/plan-execution-labels.ts`：任务中心按原因显示“DNS 暂时失败并已安全重试”“工作区切换中止”等可操作提示；未知发送后结果仍保持待对账语义。
- `handoff/PROJECT-HANDOFF.md`：添加本轮简要摘要。

## 验证与限制

- 未新增或运行测试（本轮未要求测试）。
- 未构建、启动客户端、执行真实 API 请求或重放任务。
- 需要后续确认本次具体运行原因时，请导出该次运行日志中 `lyric_write` 阶段关联的作词任务状态、`reason` 和时间；不要仅凭当前提示再次提交。当前代码改进只影响源码，安装客户端尚未更新。
- 本轮应只做差异静态核对；如果完整项目类型检查被历史诊断阻断，应记录为既有问题，不扩大修改范围。

## 影响与回退

- 影响：DeepSeek/豆包文本请求在 DNS 瞬时解析失败且明确尚未发送时增加一次有限恢复；永久网络、配置或安全错误仍会停止并说明原因。若请求已开始发送，仍不会自动重试，避免重复生成/计费。
- 回退：仅撤销 `src/core/workflow/provider-text.ts` 本轮 `EAI_AGAIN` 重试与前置原因映射，以及 `src/renderer/plan-execution-labels.ts` 对应展示和本交接条目；保留其他未提交源码修改及正式数据。
