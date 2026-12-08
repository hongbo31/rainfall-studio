# DeepSeek AI 作词请求留档（2026-12-07）

## 原因

AI 作词失败记录原先只有阶段、操作号、响应状态和最终内容，无法核对实际发往 DeepSeek 的 system/user 提示正文，难以判断模板、艺人默认、近期摘要或响应问题。

## 改动

- `src/core/lyric-writing.ts` 在请求通过 Core 校验并进入派发时，把 DeepSeek 的准确 system/user 消息、作词阶段、模型、max tokens、JSON 响应/关闭 thinking/非流式选项和本地操作号写入当前作词任务。收到请求结果后追加发送状态、HTTP 状态、供应商请求号、错误码与传输阶段；进程在请求中断时记录为“发送状态待核对”。
- `src/shared/lyric-writing.ts` 为每条请求记录增加可选类型字段，不改数据库表，不破坏旧作词任务。
- `src/renderer/components/LyricRequestLog.tsx` 提供按请求折叠查看，展开后可查看并选择/复制完整 System 指令和 User 内容。
- `src/renderer/components/PlanLyricReview.tsx` 与 `src/renderer/pages/PlanCenter.tsx` 在每个 AI 作词执行记录中显示请求记录入口；`src/renderer/pages/LyricWriting.tsx` 在 AI 作词历史中显示同一记录。
- 日志只保存已经发送或准备派发的请求消息，不保存 API Key、HTTP Authorization 头或模型响应。派发状态查询从公开上下文中排除这些长正文，避免在每次安全核对时重复传输。

## 兼容与影响

- 仅 DeepSeek AI 作词任务记录新增请求正文；其他供应商的作词内容不写入此字段。
- 仅更新后新发起的 DeepSeek 请求有完整记录。旧任务当时没有保存提示正文，不能补建。
- 请求正文包含所选提示词引擎、创作资料、歌词或评分输入等实际传给 DeepSeek 的内容，并保存在本机作品数据库；在 UI 中默认折叠，按需展开。
- 原有任务、作词历史摘要和数据库格式兼容；`requestLogs` 为可选字段。

## 验证

- `node node_modules/typescript/bin/tsc --noEmit`：通过。
- PowerShell 对本次涉及的源码、界面和交接文档逐行检查：未发现行尾空格或制表符。全工作区 `git diff --check` 在多个已修改文件报告空白告警；本轮未做全文件换行规范化或清理其他改动。
- 未运行测试、真实 DeepSeek 请求、浏览器或 Windows 原生窗口验收。

## 后续与回退

- 失败排查时展开对应计划的「查看作词记录」或 AI 作词历史请求区，按阶段检查 System 指令、User 内容和发送状态，并用本地操作号/供应商请求号核对日志。
- 如需回退，移除 `LyricJob.requestLogs`、Core 记录逻辑和 `LyricRequestLog` 界面接线即可；不清理历史作词作品或请求正文。
