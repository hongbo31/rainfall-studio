# 计划中心网易天音账号与作词文案（2026-12-15）

## 改动与影响

- 账号管理将网易云音乐入口标为「网易云音乐 / 网易天音」，沿用同一账号记录、专属会话和登录状态，支持新增、改备注、删除和打开天音。已有网易云账号无需新增或迁移。涉及 `src/renderer/pages/PlatformAccounts.tsx`。
- 未连接 AI 作词时，新配置自动引用发布平台关联风格模板的提示词引擎。连接 AI 作词时，默认引用其结果，下拉可选歌词、风格描述、歌名一、歌名二。两种画布均可切换到自定义作词文案，已有手填配置按原方式执行。关联文案按网易天音现有 3000 字符限制取前段。涉及 `PlanWorkflowForm.tsx`、`TianyinLyricFields.tsx`、`src/shared/tianyin-lyrics.ts`、`plan-center.ts` 和 `plan-workflow-graph.ts`。
- 选择上游结果时，当前歌曲的 AI 作词任务先执行，计划保存其任务 ID 和状态。重载可继续等待同一任务。天音用选定字段作词，计划只在收到该首歌曲的天音回执后推进。执行记录可以查看上游 AI 作词记录和天音结果。涉及 `src/core/plan-tianyin-lyrics.ts`、`tianyin-lyrics.ts`、`plan-workflow.ts`、`plan-qishui-studio.ts`、`generation-config.ts`、共用提示词引擎读取和 `src/renderer/pages/PlanCenter.tsx`。

## 验证

- TypeScript 和差异检查通过。10 项定向用例通过，涵盖无头账号选择和改备注、选定账号打开天音、画布连线与三种文案来源，以及旧配置、上游等待和实际计划阶段推进。妙响计划画布无头测试整套 13 项通过。
- 工作流全量校验曾以 103 通过、33 失败结束。与同一检出的 HEAD 基线对照，33 项失败名称相同。日志位于源码同级 `rainfall-studio-build/tianyin-current-tap.log`、`tianyin-baseline-tap.log`。
- 浏览器预览构建入口后台生成 `source-e67b0808`，验证 Windows Main、preload、Core、renderer 编译。真实网易账号、Windows 原生窗口、实际网易天音生成均待验收。开发阶段使用现有共享入口和隔离候选，桌面交付指针未切换。

## 后续与回退

验收时可在隔离数据中检查三种文案来源和同账号登录。回退代码前，先将需要继续运行的新版计划切换为自定义文案并去掉 AI 作词至网易天音的连线，再回退本轮文件。旧版读取新来源字段或新增连线时需要这些调整，账号库无需迁移。

