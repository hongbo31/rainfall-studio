# 妙响 AI 写歌上游保留文本模型实际结果

2026-12-14

用户确认「创意AI写歌_汽水」发给 DeepSeek 的作词请求要按引擎创作，有歌词时保留歌词，只返回风格时也可接续。重新将此行为应用到带歌词模板的妙响 AI 写歌流程。保存的计划无需修改。生成的歌词沿用现有作词评审、命名和字段映射，所选上游来源负责把风格和歌词交给妙响，汽水发布歌词字段继续读取同一首的作词材料。纯音乐和经典灵感模式沿用各自的规则。

- `src/shared/plan-workflow-fields.ts` 和 `src/renderer/components/PlanWorkflowForm.tsx` 同步妙响 AI 写歌的作词判断，并保留发布跳转字段的同期改动。
- `src/core/lyric-pipeline.ts` 和 `src/core/lyric-writing.ts` 调整提示词、按实际歌词解析回执，并为可能需要的评审保留预算。 `src/core/doubao-lyrics.ts` 使用同一解析规则，`src/core/plan-workflow.ts` 验证两种结果并保留历史证据。
- `tests/lyric-writing-pipeline.test.mjs` 与 `tests/plan-workflow-refactor.test.mjs` 覆盖歌词存在和缺省两种回执，检查初稿提示词及传给妙响的字段。

E 检出 39 项定向回归和 TypeScript 检查通过，Windows 后台候选 `source-3a3ec058`。浏览器工作台和 Windows 客户端使用同一份作词逻辑。可见客户端、实际文本 API 和真实发布未验收，已有任务未重跑，桌面入口未切换。较早 C 检出缺少妙响计划路径，只同步交接和台账。

需回退时可沿用现有桌面入口或回退本次涉及的作词判定及其测试，已生成的结果继续按原记录读取。
