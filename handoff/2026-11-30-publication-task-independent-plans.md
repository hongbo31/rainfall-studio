# 任务中心独立计划调度

日期：2026-11-30（北京时间）

## 现象与根因

用户截图中的“苏诺之音每日任务”第 6 项仍待核对，第 7 项“苏诺之音_国风技法随机结构”和第 8 项“番茄音乐平台上传”显示排队中。

任务中心在 `src/core/publication-tasks.ts` 的 `advance()` 中按计划顺序启动：已关联的任一计划处于 `blocked` 时，父任务设为 `action_required` 并立即返回；任一关联计划仍未完成时也会立即返回。未关联的计划因此一直由 `src/core/publication-task-integration.ts` 投影为 `queued`。AI 作词请求可能已发送会保留为待核对状态，旧调度把这个安全状态当成后续所有计划的串行闸门。另一个同类阻塞是手动任务遇到同计划已有执行时 `startPlan()` 返回 `null`，会一直重试该计划并挡住其后的独立计划。

普通失败本身会记录到父任务，并在后续 tick 推进；但待核对/运行中的计划会持续触发提前返回。截图第 6 项标的是“请求可能已发送”，属于待核对而非已确认失败。第 8 项尚未关联子 run，所以它仍在任务中心调度层排队，尚未进入番茄发布器；这次现象不是其他账号占用番茄浏览器。

## 修改

- `src/core/publication-tasks.ts`：不再因兄弟计划仍在运行或待核对而停止推进；每个 tick 启动一个尚未关联的计划。父任务仍保留 `action_required`，并显示待处理计划和已调度数量。
- 同计划已有执行时，手动任务将该计划记入 `deferredPlanIds`，先调度其他计划，之后再重试这一个计划；计划成功启动或记录失败时会从延后集合移除。停止整个父任务后不再重试。定时任务原有冲突跳过行为保留。
- `src/shared/publication-tasks.ts`：扩展任务运行记录的可选延后计划字段。
- 不改动子计划里的 unknown/request-may-have-been-sent 阶段，不自动重试或重发苏诺/作词请求；同计划的占用和回执保护仍生效。

## 影响与验证

- 一个任务内的独立计划现在可以同时处于运行中；调度器每个 tick 最多启动一个新计划，避免单轮同步派发整批。
- 未运行测试（用户未要求测试/验证），未构建或启动客户端。`git diff --check` 通过。`tsc --noEmit` 未发现本次修改的 `publication-tasks.ts` 或 `shared/publication-tasks.ts` 类型诊断；全仓检查仍被 `directory-run.ts`、`native-upload.ts`、`suno-cn-browser-page.ts`、`plan-execution-labels.ts` 的其他诊断及缺失依赖阻断。
- `%LOCALAPPDATA%/RainfallStudioLauncher/verified-desktop.json` 缺失，未读取生产数据库、账号资料或运行日志，也未重跑现有待核对任务。安装中的桌面客户端没有更新，因此本次修改尚未在用户当前客户端生效。

## 后续与回退

- 正式交付时从新的权威桌面指针读取 `dataRoot`，在不改写该数据根的前提下构建候选版本并完成验收后再更新同一桌面入口。现有 unknown 请求只做回执核对，不重复派发。
- 回退：恢复 `src/core/publication-tasks.ts` 与 `src/shared/publication-tasks.ts` 中本轮变更，并移除此交接文件及 `handoff/PROJECT-HANDOFF.md` 的本轮摘要；不回退其他未提交修改或生产数据。
