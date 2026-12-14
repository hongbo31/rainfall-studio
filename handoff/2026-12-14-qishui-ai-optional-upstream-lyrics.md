# 妙响 AI 写歌上游按实际回执保留歌词

2026-12-14

该候选已按用户要求撤回。见[作词回退记录](2026-12-14-lyric-writing-pre-merge-rollback.md)。

「创意AI写歌_汽水」当前模板为带歌词，旧作词判定仍读取经典灵感字段，要求文本模型只返回风格，导致选中的上游歌词没有内容可传。对接妙响 AI 写歌且歌曲类型为带歌词时，作词按提示词引擎生成。分别接受有歌词和无歌词的结果。带歌词的回执仍经过常规的评审及命名，格式、长度和输出字段按现有约定校验。返回的歌词可按已保存的字段映射传到妙响和汽水发布节点。纯音乐及经典创作沿用原有方式。

- `src/shared/plan-workflow-fields.ts` 和 `PlanWorkflowForm.tsx` 共用曲种与写歌模式判定。
- `src/core/lyric-pipeline.ts`、`lyric-writing.ts`、`doubao-lyrics.ts` 控制提示词、解析和作词阶段。 `plan-workflow.ts` 根据本次结果校验歌词及评审。兼容历史记录，已发送的作词请求保留原结果。
- `tests/plan-workflow-refactor.test.mjs` 对两种回执验证 AI 作词请求、材料保留和妙响灵感输入。 `tests/lyric-writing-pipeline.test.mjs` 验证按实际词稿识别模型返回类型。

## 验证与回退

6 项作词和计划定向用例、9 项计划配置界面用例、21 项豆包回归及 TypeScript 均通过。E 的 Windows 后台构建为 `source-4519ee07`。浏览器工作台和 Windows 客户端共用该作词逻辑。可见客户端和真实文本 API 尚未验收。生产计划、实际歌曲和已提交记录未操作，桌面入口未切换。

较早 C 检出缺少妙响计划路径，同步交接和台账。回退时可使用现有桌面入口，返回原代码无需改动计划或历史记录。
