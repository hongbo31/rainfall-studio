# 计划中心步骤日志交接（2026-12-12）

## 原因与范围

计划中心原来只有阶段状态与最终原因，无法从执行记录判断等待多久、点击了哪个元素以及错误发生在哪一步。本轮为每个阶段尝试增加结构化步骤日志和内部追加接口。

涉及 `src/shared/plan-center.ts`、`src/core/plan-center/index.ts`、`src/core/plan-center-reads.ts`、`src/core/plan-pule.ts`、`src/core/index.ts`、`src/core/plan-qishui-studio.ts`、`src/core/cover-inbox.ts`、`src/main/plan-browser-step-import.ts`、`src/main/plan-pule.ts`、`src/main/plan-cover-image.ts`、`src/main/bootstrap.ts`、`tests/plan-center.test.mjs`。平台浏览器本身的诊断采集由独立文件 `src/main/browser-step-log.ts` 提供，本轮将其与计划阶段对应。

## 接口和数据影响

- `PlanCenterStageAttempt.stepLogs?` 是可选数组，旧执行记录不含该字段仍可解析。
- 每条日志包含 `at`、`action`、`outcome`，可选 `target`、`durationMs`、`reason`、`sourceId`。单条追加时 `at` 由 Core 写入；批量导入浏览器诊断时保留浏览器实际时间。日志仅描述操作和原因，不含歌词、账号凭据或输入值。
- 内部 RPC `internal.planCenter.stepLog` 入参 `{attemptId,action,target?,durationMs?,outcome,reason?}`。记录写入与阶段记录共用现有数据库事务。日志追加不修改阶段 `updatedAt`，不改变调度和恢复口径。
- 内部 RPC `internal.planCenter.stepLogs` 入参 `{attemptId,logs}`，每批最多 500 条。`sourceId` 对同一浏览器事件去重，重启或每 2 秒轮询重复导入不会重复记账。浏览器事件按绑定的 provider/requestId 读取并导入当前 attempt，且仅记录元素标签/选择器、操作类型、耗时和错误码。
- 领取阶段、阶段状态变化、计划停止、自动核对和人工核对会自动记日志。终态重复回执沿用原有幂等逻辑，不重复追加完成日志。
- 相册绑定和发布尝试也有可选的 `stepLogs`，Core 在 claim/record 时记录开始、结果、原因和累计耗时；旧记录可缺省。谱乐/苏诺的 `music_submit` 和 `music_assets`、妙响的音乐生成按 requestId 对齐浏览器诊断。封面生图的凭据等待、接口提交、生成耗时及异常由 Main 直接写阶段日志。
- 谱乐使用 runId 作为浏览器 requestId，苏诺在 submit/assets 两阶段复用 requestId；`internal.planPule.claim` 额外返回 `attemptCreatedAt`，导入时按阶段创建时间过滤，防止上一阶段的点击混入下一阶段。苏诺 assets 在调用浏览器前由持久化 receipt 解析 requestId，失败时也能导入已有日志。
- `planCenter.runDetail.albumBindings?` 返回由当前 run 创建或被当前 run 的发布尝试引用的相册绑定，供执行记录显示；旧消费端可忽略该可选字段。
- 单阶段最多保留 2000 条；超限保留首条、截断标记和最近 1998 条，日志容量不会阻止真实阶段状态提交。`runDetail` 所读取的 `stageAttempts` 自带步骤日志，无需另建读取接口。

## 验证

- `node node_modules/typescript/bin/tsc --noEmit`：通过。
- `RAINFALL_PLAN_CENTER_TEST_OUTPUT_DIR=../rainfall-studio-build/plan-step-log node scripts/test-plan-center.mjs`：38 项中 34 通过，包括新增的点击目标、等待耗时、失败原因、批量浏览器日志幂等导入、相册和发布日志、runDetail 相册读取、旧记录兼容和终态重复回执用例。4 项失败：两项历史 UI 测试被 `OFFLINE_UNIT_NETWORK_FORBIDDEN` 拦截；调度独立 occurrence 和重启核对两个旧用例断言失败。本轮没有改这两处逻辑，需独立排查。

## 未验证与后续

- 未使用真实官网或账号验证浏览器点击日志；已在 Main 的计划执行入口接入，仍需在隔离数据和模拟页面验收事件时序及 requestId 关联。平台自动化中未覆盖的其他浏览器操作须继续通过共享诊断 hook 接入。
- 未打开 Windows 原生客户端或可见浏览器。浏览器预览和客户端共用 Core 数据结构，原生界面展示由 renderer 集成后复核。
- 若需回退，仅撤销上述四处源码和测试中本轮步骤日志改动；旧数据库数据不需迁移，新增 `stepLogs` 字段可由旧代码忽略。
