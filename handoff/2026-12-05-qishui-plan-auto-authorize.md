# 汽水计划可自动提交歌曲授权

第 16 次执行的截图显示，汽水官网授权弹窗已经就绪，计划详情仍在等待逐首授权确认。现在可在「编辑计划 → 汽水创作与发行」勾选「允许本计划自动同意汽水歌曲授权并提交审核」，保存后，新执行按该授权设置自动操作官网。

- `src/renderer/components/PlanWorkflowForm.tsx` 增加计划授权开关。默认关闭，已有计划保留原有授权方式。
- `src/shared/plan-center.ts` 和 `src/core/plan-qishui-studio.ts` 保存自动授权设置并从执行快照读取，编辑计划仅影响后续执行，也适用于任务中心启动的计划。
- `src/main/bootstrap.ts` 与 `src/main/qishui-studio.ts` 只在已获自动授权的计划中，弹窗和条款就绪后继续勾选「我已阅读并理解」、点击「同意授权」并等待官网审核回执。复用授权条款校验、执行检查和请求记录。计划详情只随执行更新进度及结果；平台管理直接执行保留原确认入口。
- `tests/qishui-studio-page.test.mjs`、`tests/plan-workflow-refactor.test.mjs` 和 `tests/plan-workflow-ui.test.mjs` 验证自动提交、原有确认、执行快照，以及编辑器保存与回显。
- 23 项官网自动化与发布界面测试、13 项计划 Core 测试、2 项计划编辑器测试、3 项默认测试、类型检查及浏览器与 Windows 共用后台构建均通过。
- 第 16 次执行的状态未被接管。真实账号、Windows 原生窗口和安装包未验收，桌面入口未切换。已有计划可在下次执行前按需开启；关闭开关并保存可恢复下一次的逐首确认，历史回执保留。
