# 汽水发布计划默认自动授权

用户明确要求汽水发布计划全程自动。截图中的拦截提示来自上一版把计划开关当作执行前置条件。此次移除该条件和编辑器开关。旧计划的字段缺省或曾保存为关闭时，都可以按原入口执行。

- `src/core/plan-qishui-studio.ts` 移除计划授权前置校验与内部请求开关。`src/main/bootstrap.ts`、`src/main/qishui-studio.ts` 依据受控的计划执行上下文衔接官网自动授权。弹窗及条款就绪后，程序勾选「我已阅读并理解」、点击「同意授权」，收到「已完成作品上传，审核中...」才完成。复用执行检查、歌名及条款核对、发布请求记录和回执保护。
- `src/renderer/components/PlanWorkflowForm.tsx` 移除授权设置。`src/shared/plan-center.ts` 继续接受旧字段以兼容已有计划和历史快照。详情与日志保留执行状态及历史错误证据。`src/renderer/components/QishuiStudioAutomation.tsx`、`src/renderer/plan-execution-labels.ts` 更新旧版拦截状态文案。平台管理的直接执行保留原有确认入口。
- `tests/plan-workflow-refactor.test.mjs` 验证缺省与关闭两种旧配置均可启动。`tests/plan-workflow-ui.test.mjs` 验证编辑器删去开关。`tests/qishui-studio-page.test.mjs` 验证计划自动授权、直接执行保留原确认方式及审核回执。
- 40 项汽水计划、网页自动化、发布及界面测试，3 项默认测试，类型检查及浏览器与 Windows 共用后台构建通过。
- 本次未重跑旧计划、改变账号配置或提交真实作品。Windows 原生窗口未验收，桌面入口未切换。回退时恢复本次代码及测试差异即可，历史计划数据和回执无需迁移。
