# 谱乐计划自动化阶段诊断

日期：2026-12-09

## 原因与目标

计划中心过去只保存“正在生成/等待下载”等阶段状态和最终错误码。遇到弹窗关闭、账号识别、控件定位、收费闸门、候选匹配或下载失败时，执行记录无法说明最后成功的动作、命中数量及失败发生在哪个环节，难以区分官网变化、页面重绘和传输问题。

## 改动

- `src/shared/pule-browser.ts`：定义严格的谱乐诊断事件结构，只允许阶段、事件、结果、原因码、控件类别、命中数量、耗时、A/B 版本、供应商歌曲 ID 和经过限制的页面路径等字段。
- `src/main/pule-session.ts`、`src/main/pule-browser-page.ts`：记录创作页导航、弹窗扫描/关闭、登录状态变化、阶段耗时、标题/歌词/风格字段写入结果、生成控件检查、收费授权闸门、提交动作、候选数量与 ID、下载确认/重试、音频接收/保存、封面处理及失败码。
- `src/main/plan-pule.ts`：将诊断事件关联到当前 run/item/stage attempt，错误处理时记录规范化错误码和错误类型。写日志失败被忽略，不改变生成和下载执行语义。
- `src/core/plan-pule.ts`：校验浏览器来源、活动 attempt 和事件 schema 后，将每个阶段最近 120 条明细保存在 stage result；歌曲提交回执与音频归档完成时保留诊断数组。
- `src/renderer/pages/PlanCenter.tsx`：在计划中心对应阶段的“阶段诊断”中列出事件和时间，显示阶段、结果、控件、候选 ID、命中数、耗时、错误码及安全化页面路径。
- 诊断不保存歌词、风格正文、账号凭据、完整 URL/query 或截图；不会触发额外提交或重试。

## 验证与限制

- `node node_modules/typescript/bin/tsc --noEmit` 通过。
- 未运行测试、真实浏览器任务或真实账号，也未生成歌曲。
- `%LOCALAPPDATA%\RainfallStudioLauncher\verified-desktop.json` 当前缺失，因此仅源码具有新日志，已安装桌面客户端尚未更新；需要恢复指针后才能按交付流程更新并验证客户端中的日志展示。

## 回退

移除 `PuleBrowserDiagnosticSchema`、Main 的诊断回调、Core `browserDiagnostic` action、PlanCenter 诊断列表和本交接条目；保留正常的步骤/生成/下载执行逻辑。
