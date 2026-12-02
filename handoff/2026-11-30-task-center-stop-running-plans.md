# 任务中心停止正在执行的关联计划

日期：2026-11-30（北京时间）

## 回退状态

用户随后要求回退本轮代码。本文件保留为历史交接记录；`src/core/publication-tasks.ts` 与 `src/renderer/pages/PublishCenter.tsx` 已恢复到本轮任务修改前状态，因此下述修复不再包含在当前源码中。下方验证结果仅对应已回退的候选版本。

## 用户现象与原因

截图中的任务显示“失败 · 当前工作流步骤执行失败”，但第一项计划仍显示 AI 作词等待，任务行操作仍是“立即执行”。源码中计划队列改成单任务串行后，局部 `blocked` 状态列表已删除，但收尾判断仍读取 `blocked.length`。当一个子计划已关联且仍运行时，下一次 tick 会抛 `ReferenceError: blocked is not defined`；外层将父任务记为通用步骤失败，子计划继续等待。页面依据父任务状态显示“立即执行”，从而无法从该任务行停止遗留的关联计划。

## 修改

- `src/core/publication-tasks.ts`：移除悬空的 `blocked.length` 判断，使已启动的运行/等待子计划维持父任务等待状态。服务列表也会核对当前任务 run 的**自有**关联计划；若旧记录的父任务已失败但自有子计划仍在运行，列表将其投影为等待/待处理状态，让界面恢复停止入口。
- 活动任务的“立即执行”按钮改为“停用”。点击后会停用后续定时，并停止该任务所有仍运行的自有计划；未启动的后续计划不会再派发。活动状态下隐藏独立的启停按钮，避免重复操作入口。
- 后端停用操作会遍历该任务的执行记录；即使父任务此前已落为终态，只要仍有本任务自有的关联计划未终结，也会向所有此类计划发送停止请求。共享运行（`owned: false`）不受影响。
- `save`、启停和手动执行会把自有子计划仍在运行的任务视作活动任务，避免重复启动或修改计划快照。
- 沿用共享运行归属保护：链接为 `owned: false` 的计划由另一个 run/任务持有，不会被本任务的停用动作中止。
- `handoff/PROJECT-HANDOFF.md` 与 `docs/project/board.md` 已同步记录。

## 验证与边界

- 修复前定向 TypeScript 检查确认错误：`src/core/publication-tasks.ts(323,9): TS2304 Cannot find name 'blocked'`。修复后 Core 定向 TypeScript 检查通过；项目级 `tsc --noEmit` 也检查了本次 renderer 文件，没有报告本次修改文件的诊断。
- 项目级类型检查仍以退出码 1 结束，报告 7 条其他文件诊断：`workflow/provider-text.ts` 的 `errorCode` 使用顺序；`fanqie/directory-run.ts` 的可迭代类型/`file` 属性；`fanqie/native-upload.ts` 的 Locator 类型；`remote-assist-server.ts` 缺少 `reflect-metadata`、`@peculiar/x509`；`RemoteAssistConnection.tsx` 缺少 `qrcode-generator`。本轮未改这些模块。
- `git diff --check` 通过。
- 未运行测试、构建、应用或真实计划；未操作用户任务记录。已存在数据库中的父任务失败记录在进入新客户端后可依据活跃子 run 投影为等待，从而可点击停止；未启动浏览器/客户端验证 UI 刷新行为。

## 后续与回退

- 打包并验收新版后，按当前桌面指针的 `dataRoot` 更新同一个入口，停止动作再做桌面交互验收。
- 回退只撤销 `src/core/publication-tasks.ts` 本轮差异及本交接、`PROJECT-HANDOFF.md` 对应段落和 `docs/project/board.md` 的 RF-028。保留其他既有未提交修改与所有用户数据。
