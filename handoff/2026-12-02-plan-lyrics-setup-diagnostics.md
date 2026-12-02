# Plan Center AI 作词初始化失败诊断（2026-12-02）

## 现场分析

苏诺之音“纯音乐精心版”第 24 次执行在 `lyric_write` 阶段记录 `TEXT_CONFIGURATION_REQUIRED`，并显示“作词任务未记录”。执行快照中的文本路由指向 DeepSeek，含 profile ID、版本和 model ID，`reason` 为空；因此现有材料不能证明文本配置缺失。

旧版 `tickPlanLyrics` 将工作流预检、快照读取、`startForPlan` 的本地任务创建和任务与阶段的关联都放在同一 `try` 中。异常消息不是全大写错误码时一律写成 `TEXT_CONFIGURATION_REQUIRED`，原始异常类别及阶段被丢弃。`startForPlan` 先将作词任务保存为本地 `ready` 工作，供应商请求由后续 worker claim 才触发；创建本地任务和关联阶段回执处在事务中。因此“作词任务未记录”符合请求派发前的本地准备/关联失败，但 #24 丢失了原始异常，无法判定究竟是 Schema 校验、运行时异常还是其他本地失败，也不能从现有日志确认具体设置字段。

`outputs.lyrics=false` 是纯音乐计划的正常配置。工作流仍用文本阶段生成歌名和器乐风格提示词供音乐节点使用；`LyricWritingService` 按 `instrumental` 生成器乐草稿并跳过歌词评分和改写。它不是本次错误的充分原因。

## 修改

- `src/core/plan-workflow.ts` 不再把未知本地失败伪装成配置缺失。显式稳定错误码照常保留；Zod 校验、TypeError 和其他本地初始化异常分别归为 `LYRIC_JOB_SETUP_VALIDATION_FAILED`、`LYRIC_JOB_SETUP_RUNTIME_FAILED` 和 `LYRIC_JOB_SETUP_FAILED`。
- 失败回执的 `result.localSetupDiagnostic` 记录固定阶段、异常类别、受限格式的本机错误码、校验问题数量和最多 3 条脱敏字段路径。不保存原始错误文字、堆栈、API 凭据或字段值。
- `src/renderer/plan-execution-labels.ts` 为旧错误明确提示其具体原因已不可恢复，并解释新诊断码。
- `src/renderer/pages/PlanCenter.tsx` 在阶段诊断中显示初始化阶段和脱敏校验摘要；针对本地失败的重试按钮显示“可能产生费用”，因为失败请求未派发，但下一次重试可能真正调用文本服务。

## 影响与验证

- 仅影响 Plan Center AI 作词失败回执、阶段诊断和重试提示；没有改变作词提示词、调用预算或供应商派发逻辑。
- `tsc --noEmit --pretty false` 通过。
- CRLF 感知的 `git diff --check` 通过；普通 `git diff --check` 会把 `PlanCenter.tsx` 已有 CRLF 行尾报告为尾随空格。
- 未新增或运行测试，未构建客户端，未打开浏览器/客户端，未调用付费模型或真实供应商。
- 当前 `%LOCALAPPDATA%\RainfallStudioLauncher\verified-desktop.json` 指针不可用，因此未读取或修改正式数据根，未更新桌面入口。
- 旧执行 #24 的具体异常及供应商用量状态不能追溯；本次代码只保证后续执行会保留足以定位本地初始化问题的脱敏信息。

## 回退

如需回退本轮诊断，可回退本交接对应的 `src/core/plan-workflow.ts`、`src/renderer/pages/PlanCenter.tsx` 和 `src/renderer/plan-execution-labels.ts` 改动；不要回退这些文件里其他任务已有的改动。
